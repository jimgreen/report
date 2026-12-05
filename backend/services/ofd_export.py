"""纯 Python 零依赖国家标准 OFD（GB/T 33190-2016）版式文档导出引擎。

支持：
- 文档设计器（自由块 + 图表 + 动态表 + KPI + 签字栏）一键导出标准 .ofd；
- 表单设计器（多 Sheet 表格 + 套打偏移）一键导出标准 .ofd；
- 优先嵌入前端传入的高清 ECharts PNG（chart_images），后台无前端时回退原生矢量 PNG；
- 可选电子签章占位区元数据（Doc_0/Signs/Signatures.xml），满足信创公文归档与验签扩展需求。
"""

from __future__ import annotations

import base64
import hashlib
import io
import re
import uuid
import zipfile
from datetime import datetime, timezone
from typing import Any, Callable
from xml.sax.saxutils import escape as _raw_xml_escape

_OFD_XML_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def xml_escape(s: Any) -> str:
    """剥除 XML 1.0 非法控制字符并转义双引号与单引号，确保 OFD XML 永不损坏。"""
    cleaned = _OFD_XML_CTRL_RE.sub("", "" if s is None else str(s))
    return _raw_xml_escape(cleaned, {'"': "&quot;", "'": "&apos;"})

from backend.services.document_export import _resolve_paper_mm, render_chart_png

OFD_NS = "http://www.ofdspec.org/2016"


def _decode_data_url_png(data_url: str) -> bytes | None:
    """将 data:image/...;base64,... 解码为合法图片字节（校验图片魔数，拒绝路径字符串乱码）。"""
    if not data_url or not isinstance(data_url, str):
        return None
    s = data_url.strip()
    if not s.lower().startswith("data:image/") or "," not in s:
        return None
    b64_part = s.split(",", 1)[1]
    try:
        raw = base64.b64decode(b64_part, validate=False)
        if len(raw) <= 24:
            return None
        if raw.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff", b"GIF87a", b"GIF89a")):
            return raw
        return None
    except Exception:
        return None


def _strip_html(text: str) -> str:
    """去除内联 HTML 标签并规整空白。"""
    if not text:
        return ""
    cleaned = re.sub(r"<[^>]+>", "", str(text))
    cleaned = cleaned.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return re.sub(r"\s+", " ", cleaned).strip()


def _wrap_lines(text: str, max_chars: int = 44) -> list[str]:
    """按近似汉字宽度折行，确保文本不超出 OFD 版心。"""
    if not text:
        return []
    out: list[str] = []
    for para in str(text).splitlines():
        cur = ""
        width = 0.0
        for ch in para:
            w = 1.0 if ord(ch) > 127 else 0.55
            if width + w > max_chars and cur:
                out.append(cur)
                cur = ch
                width = w
            else:
                cur += ch
                width += w
        if cur:
            out.append(cur)
    return out


def _build_ofd_zip(
    title: str,
    paper_w_mm: float,
    paper_h_mm: float,
    pages_xml: list[str],
    image_resources: list[tuple[int, str, bytes]],
    *,
    seal_box: dict[str, Any] | None = None,
    signer_callback: Callable[[bytes], dict[str, Any]] | None = None,
) -> bytes:
    """将页面 XML 与图片资源打包为符合 GB/T 33190-2016 的标准 OFD ZIP 字节流。"""
    doc_id = uuid.uuid4().hex
    now_str = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d")

    ofd_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<ofd:OFD xmlns:ofd="{OFD_NS}" DocType="OFD" Version="1.1">\n'
        "  <ofd:DocBody>\n"
        "    <ofd:DocInfo>\n"
        f"      <ofd:DocID>{doc_id}</ofd:DocID>\n"
        f"      <ofd:Title>{xml_escape(title or 'Report')}</ofd:Title>\n"
        "      <ofd:Author>Report</ofd:Author>\n"
        "      <ofd:Creator>Report OFD Engine v16.0</ofd:Creator>\n"
        f"      <ofd:CreationDate>{now_str}</ofd:CreationDate>\n"
        "    </ofd:DocInfo>\n"
        "    <ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot>\n"
        + ("    <ofd:Signatures>Doc_0/Signs/Signatures.xml</ofd:Signatures>\n" if (seal_box or signer_callback) else "")
        + "  </ofd:DocBody>\n"
        "</ofd:OFD>\n"
    )

    max_obj_in_xml = max((int(m) for pxml in pages_xml for m in re.findall(r'\bID="(\d+)"', pxml)), default=10)
    max_res_id = max((rid for rid, _, _ in image_resources), default=10)
    page_id_base = max(max_obj_in_xml, max_res_id, 10) + 1
    page_refs = "\n".join(
        f'    <ofd:Page ID="{page_id_base + idx}" BaseLoc="Pages/Page_{idx}/Content.xml"/>'
        for idx in range(len(pages_xml))
    )
    max_unit_id = page_id_base + len(pages_xml) + 100

    document_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<ofd:Document xmlns:ofd="{OFD_NS}">\n'
        "  <ofd:CommonData>\n"
        f"    <ofd:MaxUnitID>{max_unit_id}</ofd:MaxUnitID>\n"
        "    <ofd:PageArea>\n"
        f"      <ofd:PhysicalBox>0 0 {paper_w_mm:.2f} {paper_h_mm:.2f}</ofd:PhysicalBox>\n"
        "    </ofd:PageArea>\n"
        "    <ofd:PublicRes>PublicRes.xml</ofd:PublicRes>\n"
        "    <ofd:DocumentRes>DocumentRes.xml</ofd:DocumentRes>\n"
        "  </ofd:CommonData>\n"
        "  <ofd:Pages>\n"
        f"{page_refs}\n"
        "  </ofd:Pages>\n"
        "</ofd:Document>\n"
    )

    public_res_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<ofd:Res xmlns:ofd="{OFD_NS}" BaseLoc="Res">\n'
        "  <ofd:Fonts>\n"
        '    <ofd:Font ID="1" FontName="SimSun" FamilyName="SimSun"/>\n'
        '    <ofd:Font ID="2" FontName="SimHei" FamilyName="SimHei" Bold="true"/>\n'
        "  </ofd:Fonts>\n"
        "</ofd:Res>\n"
    )

    def _img_fmt(raw_b: bytes) -> str:
        if raw_b.startswith(b"\xff\xd8\xff"):
            return "JPEG"
        if raw_b.startswith((b"GIF87a", b"GIF89a")):
            return "GIF"
        return "PNG"

    media_items = "\n".join(
        f'    <ofd:MultiMedia ID="{res_id}" Type="Image" Format="{_img_fmt(raw_b)}"><ofd:MediaFile>{fname}</ofd:MediaFile></ofd:MultiMedia>'
        for res_id, fname, raw_b in image_resources
    )
    doc_res_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<ofd:Res xmlns:ofd="{OFD_NS}" BaseLoc="Res">\n'
        "  <ofd:MultiMedias>\n"
        f"{media_items}\n"
        "  </ofd:MultiMedias>\n"
        "</ofd:Res>\n"
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("OFD.xml", ofd_xml.encode("utf-8"))
        zf.writestr("Doc_0/Document.xml", document_xml.encode("utf-8"))
        zf.writestr("Doc_0/PublicRes.xml", public_res_xml.encode("utf-8"))
        zf.writestr("Doc_0/DocumentRes.xml", doc_res_xml.encode("utf-8"))
        for idx, pxml in enumerate(pages_xml):
            zf.writestr(f"Doc_0/Pages/Page_{idx}/Content.xml", pxml.encode("utf-8"))
        for _, fname, raw in image_resources:
            zf.writestr(f"Doc_0/Res/{fname}", raw)
        if seal_box or signer_callback:
            sb = seal_box or {}
            signer = xml_escape(str(sb.get("signer") or "待签章单位"))
            reason = xml_escape(str(sb.get("reason") or "电子公文签章"))
            doc_digest = hashlib.sha256(document_xml.encode("utf-8")).hexdigest()
            page_refs_xml = []
            for p_i, p_xml in enumerate(pages_xml):
                p_dig = hashlib.sha256(p_xml.encode("utf-8")).hexdigest()
                page_refs_xml.append(
                    f'      <ofd:Reference FileRef="/Doc_0/Pages/Page_{p_i}/Content.xml"><ofd:CheckValue>{p_dig}</ofd:CheckValue></ofd:Reference>'
                )
            sign_method = "SM2-Placeholder"
            sig_value_b64 = ""
            if signer_callback:
                cb_res = signer_callback(document_xml.encode("utf-8")) or {}
                sign_method = xml_escape(str(cb_res.get("method") or "SM2-with-SM3"))
                sig_value_b64 = xml_escape(str(cb_res.get("signature_base64") or ""))
                if cb_res.get("signer"):
                    signer = xml_escape(str(cb_res["signer"]))
            signs_xml = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                f'<ofd:Signatures xmlns:ofd="{OFD_NS}">\n'
                "  <ofd:MaxSignId>1</ofd:MaxSignId>\n"
                '  <ofd:Signature ID="1" Type="Seal" BaseLoc="Sign_0/Signature.xml"/>\n'
                "</ofd:Signatures>\n"
            )
            refs_joined = "\n".join(page_refs_xml)
            sign_detail = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                f'<ofd:Signature xmlns:ofd="{OFD_NS}">\n'
                "  <ofd:SignedInfo>\n"
                f'    <ofd:Provider ProviderName="{signer}" Version="1.0" Company="Report"/>\n'
                f"    <ofd:SignatureMethod>{sign_method}</ofd:SignatureMethod>\n"
                f"    <ofd:SignatureDateTime>{now_str}</ofd:SignatureDateTime>\n"
                '    <ofd:References CheckMethod="SHA-256">\n'
                f'      <ofd:Reference FileRef="/Doc_0/Document.xml"><ofd:CheckValue>{doc_digest}</ofd:CheckValue></ofd:Reference>\n'
                f"{refs_joined}\n"
                "    </ofd:References>\n"
                f"    <ofd:Reason>{reason}</ofd:Reason>\n"
                "  </ofd:SignedInfo>\n"
                + (f"  <ofd:SignedValue>{sig_value_b64}</ofd:SignedValue>\n" if sig_value_b64 else "")
                + "</ofd:Signature>\n"
            )
            zf.writestr("Doc_0/Signs/Signatures.xml", signs_xml.encode("utf-8"))
            zf.writestr("Doc_0/Signs/Sign_0/Signature.xml", sign_detail.encode("utf-8"))

    return buf.getvalue()


class _OfdPageBuilder:
    """面向文档与报表的 OFD 流式分页内容构建器（单位：毫米 mm）。"""

    def __init__(self, width_mm: float, height_mm: float, margin_mm: float = 16.0, offset_x: float = 0.0, offset_y: float = 0.0):
        self.w = width_mm
        self.h = height_mm
        self.mx = margin_mm + offset_x
        self.my = margin_mm + offset_y
        self.content_w = max(40.0, width_mm - margin_mm * 2)
        self.y = self.my
        self.obj_id = 10
        self.pages_objs: list[list[str]] = [[]]
        self.images: list[tuple[int, str, bytes]] = []

    def _next_id(self) -> int:
        self.obj_id += 1
        return self.obj_id

    def add_divider(self, color_hex: str = "#CBD5E1", height_px: float = 1.5) -> None:
        self._ensure_space(4.0)
        hx = str(color_hex or "#CBD5E1").strip().lstrip("#")
        rgb = "203 213 225"
        if len(hx) == 6:
            try:
                rgb = f"{int(hx[0:2], 16)} {int(hx[2:4], 16)} {int(hx[4:6], 16)}"
            except ValueError:
                pass
        lw = max(0.25, min(2.0, float(height_px or 1.5) * 0.264))
        oid = self._next_id()
        self.pages_objs[-1].append(
            f'      <ofd:PathObject ID="{oid}" Boundary="{self.mx:.2f} {self.y:.2f} {self.content_w:.2f} {lw + 1.0:.2f}" LineWidth="{lw:.2f}" Stroke="true" Fill="false">\n'
            f'        <ofd:StrokeColor Value="{rgb}"/>\n'
            f'        <ofd:AbbreviatedData>M 0 {lw / 2:.2f} L {self.content_w:.2f} {lw / 2:.2f}</ofd:AbbreviatedData>\n'
            "      </ofd:PathObject>"
        )
        self.y += lw + 2.5

    def new_page(self) -> None:
        if self.pages_objs[-1]:
            self.pages_objs.append([])
        self.y = self.my

    def _ensure_space(self, needed_mm: float) -> None:
        if self.y + needed_mm > self.h - 14.0:
            self.new_page()

    def add_text(self, text: str, *, size_mm: float = 3.6, bold: bool = False, indent_mm: float = 0.0, color: str = "24 34 48") -> None:
        clean = _strip_html(text)
        if not clean:
            return
        max_chars = max(14, int((self.content_w - indent_mm) / max(size_mm * 0.92, 2.2)))
        lines = _wrap_lines(clean, max_chars=max_chars)
        font_id = 2 if bold else 1
        line_h = size_mm * 1.55
        for ln in lines:
            self._ensure_space(line_h)
            oid = self._next_id()
            x = self.mx + indent_mm
            bw = max(10.0, self.content_w - indent_mm)
            bh = line_h
            self.pages_objs[-1].append(
                f'      <ofd:TextObject ID="{oid}" Boundary="{x:.2f} {self.y:.2f} {bw:.2f} {bh:.2f}" Font="{font_id}" Size="{size_mm:.2f}">\n'
                f'        <ofd:FillColor Value="{color}"/>\n'
                f'        <ofd:TextCode X="0" Y="{size_mm:.2f}">{xml_escape(ln)}</ofd:TextCode>\n'
                "      </ofd:TextObject>"
            )
            self.y += line_h
        self.y += 1.2

    def add_table(
        self,
        headers: list[str],
        rows: list[list[str]],
        max_rows: int = 120,
        merges: list[dict[str, Any]] | None = None,
    ) -> None:
        all_rows: list[tuple[list[str], bool]] = []
        if headers:
            all_rows.append((headers, True))
        for r in rows[:max_rows]:
            all_rows.append(([str(c) for c in r], False))
        if not all_rows:
            return
        ncols = max((len(r) for r, _ in all_rows), default=1)
        col_w = self.content_w / max(1, ncols)
        row_h = 6.5

        span_map: dict[tuple[int, int], tuple[int, int]] = {}
        covered: set[tuple[int, int]] = set()
        for m in (merges or []):
            r1, c1, r2, c2 = int(m.get("r1", 0)), int(m.get("c1", 0)), int(m.get("r2", 0)), int(m.get("c2", 0))
            if r2 < r1 or c2 < c1:
                continue
            span_map[(r1, c1)] = (r2 - r1 + 1, c2 - c1 + 1)
            for rr in range(r1, r2 + 1):
                for cc in range(c1, c2 + 1):
                    if (rr, cc) != (r1, c1):
                        covered.add((rr, cc))

        for ri, (vals, is_hdr) in enumerate(all_rows):
            self._ensure_space(row_h)
            avail_rows = max(1, int((self.h - self.my - self.y) // row_h))
            for ci in range(ncols):
                if (ri, ci) in covered:
                    continue
                rs, cs = span_map.get((ri, ci), (1, 1))
                # 跨页合并安全截断拆段：若当前页剩余高度不足容纳全部 rowspan，截断到当前页并把剩余行移交下一段锚点
                if rs > avail_rows:
                    rem_rs = rs - avail_rows
                    next_r = ri + avail_rows
                    if next_r < len(all_rows):
                        span_map[(next_r, ci)] = (rem_rs, cs)
                        covered.discard((next_r, ci))
                    rs = avail_rows
                cell_w = col_w * cs
                cell_h = row_h * rs
                txt = _strip_html(vals[ci]) if ci < len(vals) else ""
                if len(txt) > 22 * cs:
                    txt = txt[: 21 * cs] + "…"
                oid_box = self._next_id()
                x = self.mx + ci * col_w
                self.pages_objs[-1].append(
                    f'      <ofd:PathObject ID="{oid_box}" Boundary="{x:.2f} {self.y:.2f} {cell_w:.2f} {cell_h:.2f}" LineWidth="0.2" Stroke="true" Fill="{"true" if is_hdr else "false"}">\n'
                    '        <ofd:StrokeColor Value="190 200 212"/>\n'
                    + ('        <ofd:FillColor Value="238 244 252"/>\n' if is_hdr else "")
                    + f'        <ofd:AbbreviatedData>M 0 0 L {cell_w:.2f} 0 L {cell_w:.2f} {cell_h:.2f} L 0 {cell_h:.2f} C</ofd:AbbreviatedData>\n'
                    "      </ofd:PathObject>"
                )
                if txt:
                    oid_t = self._next_id()
                    ty = self.y + max(1.2, (cell_h - 3.5) / 2.0)
                    self.pages_objs[-1].append(
                        f'      <ofd:TextObject ID="{oid_t}" Boundary="{x + 1.2:.2f} {ty:.2f} {max(2.0, cell_w - 2.4):.2f} {max(3.5, cell_h - 1.5):.2f}" Font="{2 if is_hdr else 1}" Size="2.80">\n'
                        '        <ofd:FillColor Value="24 34 48"/>\n'
                        f'        <ofd:TextCode X="0" Y="3.00">{xml_escape(txt)}</ofd:TextCode>\n'
                        "      </ofd:TextObject>"
                    )
            self.y += row_h
        self.y += 2.5

    def add_image(self, png_bytes: bytes, caption: str = "", height_mm: float = 58.0) -> None:
        if not png_bytes:
            return
        self._ensure_space(height_mm + 6.0)
        rid = self._next_id()
        ext = "jpg" if png_bytes.startswith(b"\xff\xd8\xff") else ("gif" if png_bytes.startswith((b"GIF87a", b"GIF89a")) else "png")
        fname = f"img_{rid}.{ext}"
        self.images.append((rid, fname, png_bytes))
        oid = self._next_id()
        w = self.content_w
        h = height_mm
        self.pages_objs[-1].append(
            f'      <ofd:ImageObject ID="{oid}" Boundary="{self.mx:.2f} {self.y:.2f} {w:.2f} {h:.2f}" ResourceID="{rid}" CTM="{w:.2f} 0 0 {h:.2f} 0 0"/>'
        )
        self.y += h + 1.5
        if caption:
            self.add_text(caption, size_mm=2.9, color="90 104 122")

    def build_pages_xml(
        self,
        header_text: str = "",
        footer_text: str = "",
        page_num_start: int = 1,
        page_num_format: str = "arabic",
        show_header: bool = True,
        show_footer: bool = True,
        different_first_page: bool = False,
    ) -> list[str]:
        from backend.services.document_export import format_page_num
        out: list[str] = []
        total_p = len(self.pages_objs)
        start_no = max(1, int(page_num_start or 1))
        tot_lbl = format_page_num(total_p, page_num_format)
        for idx, objs in enumerate(self.pages_objs):
            extra: list[str] = []
            skip_hf = bool(different_first_page and idx == 0)
            cur_lbl = format_page_num(start_no + idx, page_num_format)
            sub_pn = lambda s: s.replace("&P", cur_lbl).replace("&N", tot_lbl)
            if show_header and not skip_hf and header_text:
                hid = self._next_id()
                extra.append(
                    f'      <ofd:TextObject ID="{hid}" Boundary="{self.mx:.2f} 6.00 {self.content_w:.2f} 5.00" Font="1" Size="2.60">\n'
                    '        <ofd:FillColor Value="110 124 142"/>\n'
                    f'        <ofd:TextCode X="0" Y="2.80">{xml_escape(_strip_html(sub_pn(header_text)))}</ofd:TextCode>\n'
                    "      </ofd:TextObject>"
                )
            if show_footer and not skip_hf:
                page_lbl = f"第 {cur_lbl} 页 / 共 {tot_lbl} 页"
                ftr_base = _strip_html(sub_pn(footer_text)) if footer_text else ""
                ftr_full = f"{ftr_base}   {page_lbl}".strip() if (ftr_base and "&P" not in footer_text) else (ftr_base or page_lbl)
                fid = self._next_id()
                extra.append(
                    f'      <ofd:TextObject ID="{fid}" Boundary="{self.mx:.2f} {self.h - 10.0:.2f} {self.content_w:.2f} 5.00" Font="1" Size="2.60">\n'
                    '        <ofd:FillColor Value="110 124 142"/>\n'
                    f'        <ofd:TextCode X="0" Y="2.80">{xml_escape(ftr_full)}</ofd:TextCode>\n'
                    "      </ofd:TextObject>"
                )
            layer_id = self._next_id()
            body = "\n".join(objs + extra)
            pxml = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                f'<ofd:Page xmlns:ofd="{OFD_NS}">\n'
                "  <ofd:Area>\n"
                f"    <ofd:PhysicalBox>0 0 {self.w:.2f} {self.h:.2f}</ofd:PhysicalBox>\n"
                "  </ofd:Area>\n"
                "  <ofd:Content>\n"
                f'    <ofd:Layer ID="{layer_id}">\n'
                f"{body}\n"
                "    </ofd:Layer>\n"
                "  </ofd:Content>\n"
                "</ofd:Page>\n"
            )
            out.append(pxml)
        return out


def export_document_to_ofd(
    doc_config: dict[str, Any],
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
    seal_box: dict[str, Any] | None = None,
    signer_callback: Callable[[bytes], dict[str, Any]] | None = None,
) -> bytes:
    """将动态文档导出为国家标准 OFD（GB/T 33190-2016）版式文件字节流。"""
    page_cfg = rendered.get("page") or doc_config.get("page") or {}
    pw, ph = _resolve_paper_mm(page_cfg)
    pb = _OfdPageBuilder(pw, ph)
    chart_map = chart_images or {}

    blocks = rendered.get("blocks") or []
    if not blocks:
        pb.add_text(title or "Report", size_mm=5.6, bold=True)
    for idx, b in enumerate(blocks):
        bt = b.get("type") or "paragraph"
        if bt == "pagebreak":
            pb.new_page()
            continue
        if bt == "heading":
            lvl = int(b.get("level") or 2)
            sz = 6.2 if lvl == 1 else (4.6 if lvl == 2 else 3.9)
            pb.add_text(b.get("text") or "", size_mm=sz, bold=True, color="15 44 92")
        elif bt in ("paragraph", "callout", "ai_insight", "ai_analysis"):
            txt = b.get("text") or b.get("content") or b.get("summary") or ""
            if b.get("title") and bt in ("callout", "ai_insight", "ai_analysis"):
                pb.add_text(str(b.get("title")), size_mm=3.8, bold=True, color="15 44 92")
            if txt:
                pb.add_text(str(txt), size_mm=3.5)
        elif bt == "cover_banner":
            if b.get("title"):
                pb.add_text(str(b.get("title")), size_mm=7.2, bold=True, color="15 44 92")
            if b.get("subtitle"):
                pb.add_text(str(b.get("subtitle")), size_mm=4.2, color="71 85 105")
            meta_parts = [str(b.get(k)) for k in ("author", "org", "date", "docNo") if b.get(k)]
            if meta_parts:
                pb.add_text("    ".join(meta_parts), size_mm=3.2, color="100 116 139")
        elif bt == "toc_preview":
            pb.add_text(str(b.get("title") or "目    录"), size_mm=4.8, bold=True, color="15 44 92")
            for item in (b.get("items") or []):
                if isinstance(item, dict):
                    lvl = max(1, int(item.get("level") or 1))
                    indent = "  " * (lvl - 1)
                    it_txt = str(item.get("text") or item.get("title") or "")
                    pg_no = item.get("page") or ""
                    line = f"{indent}{it_txt}" + (f" ...... {pg_no}" if pg_no else "")
                else:
                    line = str(item)
                if line.strip():
                    pb.add_text(line, size_mm=3.3)
        elif bt == "image":
            img_raw = _decode_data_url_png(b.get("src") or b.get("dataUrl") or "")
            cap = str(b.get("caption") or b.get("title") or "")
            if img_raw:
                h_mm = max(20.0, min(140.0, float(b.get("heightMm") or 52.0)))
                pb.add_image(img_raw, caption=cap, height_mm=h_mm)
            elif cap:
                pb.add_text(f"[图片] {cap}", size_mm=3.3, color="71 85 105")
        elif bt == "textbox":
            if b.get("title"):
                pb.add_text(str(b.get("title")), size_mm=3.7, bold=True, color="15 44 92")
            pb.add_text(str(b.get("text") or b.get("content") or ""), size_mm=3.4)
        elif bt == "code":
            lang = str(b.get("language") or b.get("lang") or "").strip()
            if lang:
                pb.add_text(f"[{lang}]", size_mm=2.9, bold=True, color="71 85 105")
            pb.add_text(str(b.get("code") or b.get("text") or ""), size_mm=3.1, color="30 41 59")
        elif bt == "math":
            formula_txt = str(b.get("expr") or b.get("latex") or b.get("formula") or b.get("text") or "")
            if formula_txt:
                pb.add_text(formula_txt, size_mm=3.6, color="15 23 42")
        elif bt == "kpi":
            items = b.get("items") or []
            if items:
                hdrs = [str(it.get("label") or "") for it in items]
                vals = [f"{it.get('value', '')}{it.get('unit', '')}" for it in items]
                pb.add_table(hdrs, [vals])
        elif bt == "table":
            cols = [str(c.get("label") or c.get("field") or c) if isinstance(c, dict) else str(c) for c in (b.get("columns") or [])]
            rows = b.get("rows") or []
            norm_rows: list[list[str]] = []
            for r in rows:
                if isinstance(r, dict):
                    norm_rows.append([str(r.get(c.get("field") if isinstance(c, dict) else c, "")) for c in (b.get("columns") or [])])
                elif isinstance(r, (list, tuple)):
                    norm_rows.append([str(x) for x in r])
            if b.get("title"):
                pb.add_text(str(b.get("title")), size_mm=3.6, bold=True)
            rg_merges = (b.get("reportGrid") or {}).get("merges") if isinstance(b.get("reportGrid"), dict) else None
            pb.add_table(cols, norm_rows, merges=rg_merges)
        elif bt == "divider":
            pb.add_divider(str(b.get("color") or "#CBD5E1"), float(b.get("height") or 1.5))
        elif bt == "chart":
            ctitle = str(b.get("title") or "")
            if b.get("chartType") == "image":
                img_u = str((b.get("style") or {}).get("url") or b.get("src") or b.get("dataUrl") or "")
                png_raw = _decode_data_url_png(img_u)
            else:
                raw_override = chart_map.get(str(idx)) or chart_map.get(b.get("id") or "") or chart_map.get(ctitle)
                png_raw = _decode_data_url_png(raw_override) if raw_override else None
                if not png_raw:
                    try:
                        png_raw = render_chart_png(b, width=680, height=300)
                    except Exception:
                        png_raw = None
            if png_raw:
                pb.add_image(png_raw, caption=ctitle, height_mm=56.0)
            elif ctitle:
                pb.add_text(f"[图表] {ctitle}", size_mm=3.4, bold=True)
        elif bt == "signature":
            left_l = b.get("left") or b.get("leftLabel") or "制表人"
            center_l = b.get("center") or ""
            right_l = b.get("right") or b.get("rightLabel") or "审核人"
            sig_line = f"签字栏：{left_l} ________" + (f"    {center_l} ________" if center_l else "") + f"    {right_l} ________"
            pb.add_text(sig_line, size_mm=3.3)

    hdr_txt = str(page_cfg.get("headerText") or page_cfg.get("headerCenter") or page_cfg.get("headerLeft") or page_cfg.get("headerRight") or title or "")
    ftr_txt = str(page_cfg.get("footerText") or page_cfg.get("footerCenter") or page_cfg.get("footerLeft") or page_cfg.get("footerRight") or "")
    pn_start = max(1, int(page_cfg.get("pageNumberStart", 1) or 1))
    pn_fmt = str(page_cfg.get("pageNumFormat") or "arabic")
    show_hdr = bool(page_cfg.get("showHeader", True))
    show_ftr = bool(page_cfg.get("showFooter", True))
    diff_first = bool(page_cfg.get("differentFirstPage", False))
    return _build_ofd_zip(
        title=title or rendered.get("title") or "Report",
        paper_w_mm=pw,
        paper_h_mm=ph,
        pages_xml=pb.build_pages_xml(
            header_text=hdr_txt,
            footer_text=ftr_txt,
            page_num_start=pn_start,
            page_num_format=pn_fmt,
            show_header=show_hdr,
            show_footer=show_ftr,
            different_first_page=diff_first,
        ),
        image_resources=pb.images,
        seal_box=seal_box,
        signer_callback=signer_callback,
    )


def export_report_to_ofd(
    rendered: dict[str, Any],
    title: str = "Report",
    chart_images: dict[str, str] | None = None,
    seal_box: dict[str, Any] | None = None,
    signer_callback: Callable[[bytes], dict[str, Any]] | None = None,
) -> bytes:
    """将统计表单渲染结果导出为国家标准 OFD 版式文件字节流。"""
    sheets = rendered.get("sheets") or []
    ps = (sheets[0].get("pageSetup") if sheets else None) or {}
    orient = str(ps.get("orientation") or "portrait").lower()
    pw, ph = (297.0, 210.0) if orient == "landscape" else (210.0, 297.0)
    off_x = float(ps.get("offsetXmm") or 0.0)
    off_y = float(ps.get("offsetYmm") or 0.0)
    pb = _OfdPageBuilder(pw, ph, offset_x=off_x, offset_y=off_y)
    pb.add_text(title or "Report", size_mm=5.2, bold=True, color="15 44 92")

    for s_idx, sheet in enumerate(sheets):
        if s_idx > 0:
            pb.new_page()
        sname = sheet.get("name") or f"Sheet{s_idx + 1}"
        if len(sheets) > 1:
            pb.add_text(sname, size_mm=4.0, bold=True)
        rows_n = min(int(sheet.get("rows") or 0), 150)
        cols_n = min(int(sheet.get("cols") or 0), 16)
        cells = sheet.get("cells") or {}
        grid_rows: list[list[str]] = []
        row_remap: dict[int, int] = {}
        for r in range(rows_n):
            row_vals = []
            non_empty = False
            for c in range(cols_n):
                cd = cells.get(f"{r},{c}")
                val = str(cd.get("display", "")) if isinstance(cd, dict) else ("" if cd is None else str(cd))
                if val.strip():
                    non_empty = True
                row_vals.append(val)
            if non_empty:
                row_remap[r] = len(grid_rows)
                grid_rows.append(row_vals)
        if grid_rows:
            remapped_merges: list[dict[str, Any]] = []
            for mg in (sheet.get("merges") or []):
                if not isinstance(mg, dict):
                    continue
                r1, r2 = int(mg.get("r1", 0)), int(mg.get("r2", 0))
                c1, c2 = int(mg.get("c1", 0)), int(mg.get("c2", 0))
                if c1 >= cols_n or c2 < c1:
                    continue
                c2 = min(c2, cols_n - 1)
                mapped_rs = [row_remap[rr] for rr in range(r1, r2 + 1) if rr in row_remap]
                if mapped_rs:
                    remapped_merges.append({
                        **mg,
                        "r1": min(mapped_rs),
                        "r2": max(mapped_rs),
                        "c1": c1,
                        "c2": c2,
                    })
            pb.add_table(grid_rows[0], grid_rows[1:], merges=remapped_merges)

    for cid, data_url in (chart_images or {}).items():
        raw = _decode_data_url_png(data_url)
        if raw:
            pb.add_image(raw, caption=f"图表 {cid}", height_mm=54.0)

    pc = rendered.get("printConfig") or {}
    return _build_ofd_zip(
        title=title or "Report",
        paper_w_mm=pw,
        paper_h_mm=ph,
        pages_xml=pb.build_pages_xml(header_text=str(pc.get("headerText") or title or ""), footer_text=str(pc.get("footerText") or "")),
        image_resources=pb.images,
        seal_box=seal_box,
        signer_callback=signer_callback,
    )
