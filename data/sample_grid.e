<! System=Report_EMS Version=1.0 Code=UTF-8 Time='2026-11-29 12:00:00' !>
// 电力系统厂站与母线负荷示范 E 文件（可直接作为 E 文件数据源加载或 SQL 跨表联查）
<Substation::Area>
@ id name region voltage_kv capacity_mva status
% 编号 厂站名称 所属区域 电压等级(kV) 装机容量(MVA) 运行状态
# 101 '华东500kV枢纽站' 华东 500 1800 正常
# 102 '华南220kV变电站' 华南 220 960 正常
# 103 '华北500kV特高压站' 华北 500 2400 重载
# 104 '西南水电汇集站' 西南 500 1500 正常
</Substation::Area>

<BusLoad>
@ station_id bus_name active_mw reactive_mvar voltage_pu
% 厂站编号 母线名称 有功负荷(MW) 无功负荷(Mvar) 电压标幺值
# 101 '500kV I母' 1240.5 185.2 1.012
# 102 '220kV II母' 680.8 92.4 0.998
# 103 '500kV 主母线' 2110.3 310.6 0.985
# 104 '500kV 汇集母线' 990.0 120.0 1.005
</BusLoad>
