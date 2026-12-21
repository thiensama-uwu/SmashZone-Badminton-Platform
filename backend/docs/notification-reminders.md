# Nhắc lịch trong Notification Service

## Ranh giới và quyết định

Gateway chuyển GET /reminders/status, GET /reminders/logs và POST /reminders/trigger tới Notification trên cổng nội bộ 3006. Cả ba API yêu cầu vai trò ADMIN hoặc STAFF. GET /notifications vẫn chỉ trả lịch sử của người đang đăng nhập. Nhãn booking.reminder được giữ cho NotificationBell. Không có route AMQP mới nào mang tên này.

```mermaid
sequenceDiagram
    participant R as Reminder Module
    participant B as Booking
    participant C as Court
    participant N as Notification Module
    participant D as notification_db
    loop Mỗi 60 giây
        R->>B: GET /internal/bookings/upcoming?withinHours=2
        B-->>R: CONFIRMED, có người đặt, còn trong hạn
        R->>C: GET /internal/courts/batch
        C-->>R: Tên sân hoặc dùng nội dung rút gọn
        opt Có ứng viên
          R->>B: Đọc lại lịch sau khi tra sân
          B-->>R: Danh sách mới nhất
          R->>D: Mở giao dịch, khóa theo lịch và kiểm tra khóa duy nhất
          alt Còn hiệu lực và chưa nhắc
            R->>D: Tạo ReminderLog
            R->>N: deliverReminder(tx, ...)
            N->>D: Thông báo và biên nhận
            R->>D: Commit
          else Đã nhắc hoặc quá giờ
            R-->>R: Bỏ qua
          end
        end
    end
```

Notification có tiến trình, lịch quét, kiểm tra sẵn sàng và kho dữ liệu riêng với Booking. Booking truy vấn booking_db. Không cấp quyền đọc chéo. Hướng 4 nói đến một dịch vụ độc lập quét cơ sở dữ liệu. Cần xác nhận cách hiểu về định kỳ truy vấn qua API và việc dùng chung đơn vị triển khai với chức năng thông báo.

REMINDER_CRON_INTERVAL_MS mặc định 60000, REMINDER_LEAD_HOURS mặc định 2 (1–24). Có lượt đầu sau 5 giây, sau đó dùng một bộ định thời lặp. Không chạy thêm cron bên ngoài. Một tiến trình bỏ qua lượt quét chồng lấn. Khóa giao dịch và chỉ mục duy nhất theo mã lượt đặt, ngày, giờ bắt đầu, giờ kết thúc và số giờ báo trước bảo vệ cả khi có nhiều giao dịch. Đổi ngưỡng tạo khóa khác. Đổi giờ cho phép nhắc phiên bản giờ mới. Quay lại chính giờ cũ với cùng ngưỡng sẽ gặp khóa đã lưu.

SENT của bản ghi mới nghĩa là đã ghi bền vững thông báo trong ứng dụng, chưa chắc người dùng đã đọc. queued giữ giá trị 0 để tương thích. Lỗi ghi làm toàn bộ giao dịch quay lui. Lượt tiếp theo lấy lại các lịch còn hạn. Nếu Booking gián đoạn đến quá giờ, hệ thống bỏ qua lịch đó. Vẫn còn khoảng thời gian ngắn giữa lần đọc cuối và lúc commit, vì hai cơ sở dữ liệu độc lập. Hủy sau khi gửi không xóa lịch sử. RabbitMQ tiếp tục dùng cho các sự kiện liên dịch vụ như payment.completed và booking.confirmed. Khi broker ngừng, trạng thái /ready có thể báo messaging=degraded.

## Nâng cấp ngoại tuyến có dữ liệu

Không chạy thao tác nhập trên hệ thống mới. Migration 0002_booking_wallet của Notification đã có đủ 12 cột, khóa và hai chỉ mục. Không tạo lại bảng. Không đưa tài khoản của hệ thống cũ vào container mới.

1. Chặn trigger thủ công và quét mới trong cửa sổ bảo trì. Để luồng cũ xử lý hết outbox, queue, retry và DLQ. Sau khi dừng tiến trình cũ, kiểm tra lại không còn bản ghi chưa phát, đang xử lý hoặc QUEUED. Nếu còn, dừng chuyển đổi và đối soát trước khi tiếp tục. Không chạy hai bộ quét. Sao lưu cả hai cơ sở dữ liệu và giữ nguyên volume. Đối chiếu các bản ghi SENT cũ với thông báo đã nhận theo payload.reminderDedupKey vì trước đây SENT chỉ xác nhận phát lên broker.
2. Dùng psql của người vận hành trên **nguồn đã dừng ghi**. Xuất vào thư mục riêng được bảo vệ, ngoài Git. Đối chiếu số dòng với SELECT count(*) FROM reminder_logs. Giữ nguyên lịch sử outbox ở bản sao lưu nguồn, không phát lại vào hệ thống mới.

```sql
\copy (SELECT id,booking_id,user_id,court_id,booking_date,start_time,end_time,lead_hours,status,dedup_key,reminded_at,created_at FROM reminder_logs ORDER BY id) TO 'reminders.csv' WITH (FORMAT csv, HEADER true)
```

3. Chạy migration của Notification tới phiên bản hiện tại, vẫn dừng ứng dụng. Từ cùng thư mục chứa CSV, mở psql kết nối riêng tới notification_db rồi dùng lệnh \i với đường dẫn tuyệt đối tới backend/scripts/cutover-reminders.sql. Nhập qua bảng tạm trong một giao dịch. Sai trạng thái, trùng ID khác khóa hoặc khác thông tin cùng khóa sẽ làm hủy giao dịch. Bản ghi đã có cùng khóa và cùng nghiệp vụ được giữ nguyên. Kiểm tra matched bằng số dòng nguồn và tổng số khóa phân biệt ở đích. Không tiếp tục nếu có chênh lệch.
4. Vô hiệu hóa chế độ tự khởi động lại của container cũ đã dừng. Khởi động cấu hình mới, kiểm tra docker compose ps, /ready, /reminders/status và /reminders/logs sau hai lượt quét. Nếu cần quay lui trước khi mở lại lưu lượng, dừng Notification mới, đối soát phần phát sinh rồi mới khôi phục phiên bản và dữ liệu đã sao lưu. Không dùng down -v.

Kiểm thử tự động với PostgreSQL tách biệt nằm trong migrations.test.js, projections-notifications.test.js và reminder-module.test.js. Không dùng dữ liệu sản xuất để chạy thử.
