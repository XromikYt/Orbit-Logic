# Настройки gunicorn — «боевого» сервера для Flask на хостинге.
# Команда запуска на хостинге:  gunicorn app:app
# (gunicorn сам подхватывает этот файл из папки проекта)
import os

bind = "0.0.0.0:" + os.environ.get("PORT", "8080")   # Timeweb Cloud Apps ждёт приложение на 8080
workers = 2                                          # два процесса: запросы не ждут друг друга
timeout = 60
accesslog = "-"                                      # журнал запросов — в логи приложения
