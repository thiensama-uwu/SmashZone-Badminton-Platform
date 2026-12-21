# Tổng quan quản lý lỗi và truy vết lỗi trong SmashZone

Tài liệu này giải thích cách hệ thống phát hiện lỗi, lần theo nguyên nhân và tiếp tục xử lý sau sự cố. Nội dung mô tả code đã triển khai và kiểm chứng trong môi trường test riêng.

## 1. Hai nhiệm vụ chính

- **Quản lý lỗi:** xác định lỗi gì, trả thông báo nào, có thể thử lại hay phải dừng, và bảo vệ dữ liệu khi xử lý thất bại.
- **Truy vết lỗi:** nối các log của cùng một request hoặc sự kiện để biết lỗi bắt đầu ở đâu, qua những service nào và đã xử lý đến bước nào.

Các service dùng chung thư viện xử lý HTTP, context truy vết, logger, error handler và RabbitMQ. Mỗi service vẫn sở hữu database và nghiệp vụ riêng.

## 2. Hệ thống lần theo một luồng như thế nào?

Gateway nhận hoặc tạo **Correlation ID**, rồi truyền ID đó qua HTTP tới các service. Khi tạo sự kiện, ID được lưu trong Outbox và truyền qua RabbitMQ tới consumer. Retry sự kiện giữ nguyên Correlation ID và Event ID.

| Thông tin | Dùng để làm gì? |
| --- | --- |
| `correlationId` | Nối các request, log và sự kiện trong cùng một luồng xử lý |
| `eventId` | Nhận diện một sự kiện, kể cả khi được gửi lại |
| `operationId` | Theo dõi thao tác nghiệp vụ hoặc tiến trình Saga khi có ngữ cảnh tương ứng |
| `service`, `errorCode` | Xác định nơi ghi log và loại lỗi |
| `timestamp`, `level`, `message` | Biết lỗi xảy ra khi nào, mức độ và nội dung |

Các thao tác HTTP độc lập có thể có Correlation ID khác nhau; có thể liên kết tiếp bằng operation/booking/event ID. Saga lưu Correlation ID vào database để worker khôi phục được luồng sau khi khởi động lại.

## 3. Khi API gặp lỗi

Lỗi đi qua error handler dùng chung để trả response thống nhất gồm `code`, `message`, `details` và `correlation_id`.

| Nhóm lỗi | Cách xử lý tổng quát |
| --- | --- |
| Nhập liệu không hợp lệ | Trả lỗi 400, hoặc 413 nếu vượt dung lượng cho phép |
| Chưa đăng nhập / không đủ quyền | Trả 401 / 403 |
| Xung đột nghiệp vụ, như đặt trùng sân | Trả 409 cùng mã lỗi nghiệp vụ |
| Mất kết nối, timeout hoặc service phụ thuộc lỗi | Trả lỗi phù hợp như 502 / 503 / 504 |
| Lỗi nội bộ không dự kiến | Trả 500 với thông báo an toàn |

Client không nhận stack trace hay chi tiết database của lỗi nội bộ. Thông tin kỹ thuật được lưu trong log; giao diện hiện mã hỗ trợ với lỗi 5xx để tra cứu. Log cũng phân biệt lỗi tại service hiện tại với lỗi do service khác trả về.

Log ứng dụng dùng JSON chung: hoạt động bình thường ở mức `info`, lỗi nghiệp vụ dự kiến thường ở `warn`, lỗi nội bộ ở `error`. Password, token, OTP và nội dung payload không cần thiết được loại bỏ hoặc che đi.

## 4. Hệ thống phục hồi và bảo vệ dữ liệu ra sao?

| Cơ chế | Vai trò trong SmashZone |
| --- | --- |
| **Graceful Degradation** | RabbitMQ mất kết nối không tự làm toàn bộ HTTP ngừng phục vụ; API không cần broker vẫn có thể hoạt động |
| **Transactional Outbox** | Lưu thay đổi dữ liệu và sự kiện trong cùng transaction; worker gửi sự kiện khi RabbitMQ hoạt động trở lại |
| **Inbox và Idempotency** | Bảo vệ các thao tác đã triển khai khỏi tác động trùng khi nhận lại sự kiện hoặc yêu cầu |
| **Retry có backoff** | Thử lại lỗi phù hợp với khoảng chờ tăng dần; HTTP client không tự gửi lại thao tác ghi |
| **DLQ** | Giữ sự kiện không xử lý được hoặc đã hết lượt retry để điều tra, sửa nguyên nhân rồi replay chủ động |
| **Saga** | Lưu tiến trình nghiệp vụ xuyên service trong DB; tiếp tục các bước còn dang dở sau lỗi hoặc restart |
| **Circuit Breaker** | Tạm ngừng một số truy vấn tới dependency đang lỗi, sau đó thử phục hồi; không áp dụng cho mọi API |

Với xóa tài khoản, hệ thống khóa tài khoản trước, chặn token cũ và ưu tiên tiếp tục hoàn thành việc xóa. Các cơ chế transaction, compensation và khóa database của booking/payment vẫn được giữ.

**Ví dụ:** khách tạo booking khi RabbitMQ đang tắt. Booking và sự kiện được lưu vào DB/Outbox, nhưng booking vẫn chờ thanh toán; hệ thống không tự coi là đã xác nhận. Khi broker phục hồi, sự kiện được gửi, Payment chuẩn bị yêu cầu thanh toán, rồi các bước tiếp theo cập nhật trạng thái thực tế.

## 5. Dữ liệu thiếu được thể hiện thế nào?

- Lịch đặt sân là dữ liệu bắt buộc: đọc Booking thất bại phải trả lỗi, không được coi danh sách rỗng là sân còn trống.
- Thông tin phụ trợ như tên khách/tên sân có thể thiếu: vẫn trả phần booking có được, kèm `warnings` và `dataStatus` để giao diện cảnh báo.
- Report đồng bộ theo sự kiện nên có thể trễ; response và giao diện thể hiện điều này. Broker kết nối lại không đồng nghĩa mọi dữ liệu đã bắt kịp.

## 6. Xem log ở đâu?

```mermaid
flowchart LR
    A[Gateway và các service] -->|Log JSON| B[Docker logs]
    B --> C[Alloy thu thập]
    C --> D[Loki lưu trữ]
    D --> E[Grafana tìm kiếm]
```

Khi cần điều tra:

1. Lấy `x-request-id` trên response hoặc `correlation_id` trong lỗi API.
2. Mở Grafana → **Explore** → datasource **SmashZone Logs**.
3. Chọn khoảng thời gian và lọc theo Correlation ID; thêm service/error code nếu cần.
4. Theo dõi Event ID hoặc Operation ID để kiểm tra retry, DLQ và tiến trình Saga.

Ví dụ LogQL, thay `ID_CAN_TRA` bằng ID thực:

```logql
{project="smashzone-resilience"} | json | correlationId="ID_CAN_TRA" | __error__=""
```

Môi trường kiểm chứng: ứng dụng tại `http://localhost:5194`, Grafana tại `http://localhost:3390/explore`. Stack thường dùng `5174` vẫn sử dụng image cũ cho tới khi được cập nhật Docker.

Hệ thống log chạy tách khỏi nghiệp vụ, không phải điều kiện để API hoạt động. Log có giới hạn buffer/lưu trữ và có thể mất khi sự cố kéo dài; sự kiện nghiệp vụ được bảo vệ riêng bằng Outbox/Inbox. DLQ vẫn cần người vận hành xử lý, và các kiểm thử hiện tại không phải cam kết về tải hoặc HA production.

Chi tiết triển khai, file thay đổi và bằng chứng kiểm thử nằm trong [báo cáo kỹ thuật](tracing-error-recovery-2026-12-20.md).
