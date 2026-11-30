FROM python:3.12-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    REPORT_HOST=0.0.0.0 \
    REPORT_PORT=18085 \
    REPORT_DATA_DIR=/app/data

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend
COPY run.py .

VOLUME ["/app/data"]
EXPOSE 18085

CMD ["python", "run.py"]
