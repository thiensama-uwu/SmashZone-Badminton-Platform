# Kiểm chứng bản demo Booking / Wallet

Ngày thực hiện: 11/12/2026. Nhánh: `codex/booking-wallet-architecture`.

## Kết quả đã chạy

| Kiểm tra                                             | Kết quả                         | Bằng chứng / phạm vi                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:unit`                                  | 30/30                           | Thuật toán, oracle độc lập cho 256 kiểu chiếm chỗ, pricing, contracts, phân quyền Payment, seed guard, DB boundaries và discovery                                      |
| `npm run test:integration`                           | 20/20 trên PostgreSQL 16 Docker | `artifacts/integration-pg16-final.log`; database `*_integration_db` riêng, không dùng DB demo                                                                          |
| `npm run test:migrations`                            | 7/7                             | `artifacts/migrations-final.log`; cả schema mới và nâng cấp có dữ liệu Auth/Booking/Payment cũ, constraint số dư                                                       |
| `npm run test:broker`                                | 1/1 trên RabbitMQ 3.13 Docker   | `artifacts/broker-final.log`; mandatory/confirm, retry hết hạn vào DLQ, replay và đóng kết nối cưỡng bức rồi khôi phục                                                 |
| `GATEWAY_URL=http://127.0.0.1:3100 npm run test:api` | 1/1                             | `artifacts/api-final.log`; đăng ký → giữ chỗ → trả ví → xác nhận → hủy → hoàn tiền qua Gateway và RabbitMQ thật                                                        |
| `npm run test:replicas`                              | 1/1                             | `artifacts/replicas-final.log`; DNS thấy 2 Booking và 2 Payment đều ready, chọn luân phiên; 12 giữ chỗ chỉ 1 thắng, 12 trả tiền chỉ 1 ledger debit, 6 hủy chỉ 1 refund |
| Playwright toàn bộ trên Docker                       | 11/11                           | `artifacts/playwright-docker-final.log`; Chromium, frontend 5174, Gateway 3100                                                                                         |
| Playwright kiểm tra route sau khi siết assertion     | 3/3                             | `artifacts/playwright-routes-final.log`; public/admin/customer không có JS page error hay API HTTP >=400 trong các thao tác bình thường được thử                       |
| ESLint và Vite build                                 | Thành công                      | `npm --prefix frontend run lint`, `artifacts/frontend-build-final.log`; thư viện biểu đồ có cảnh báo chunk >500 KB                                                     |
| Docker build / khởi động                             | Thành công                      | `artifacts/docker-build-final.log`, `artifacts/docker-start-final.log`; Gateway +7 service nghiệp vụ, Booking/Payment mỗi loại 2 instance                              |
| Chạy lại bootstrap trên DB có dữ liệu                | Thành công, không seed lại      | `artifacts/bootstrap-repeat-final.log`: `Existing data retained; demo seed skipped.`                                                                                   |
| Diff / OpenAPI                                       | Thành công                      | `git -c core.autocrlf=false diff --check`; parse JSON OpenAPI thực tế                                                                                                  |

Các biến môi trường trong bảng mô tả giá trị khi chạy; trên PowerShell dùng `$env:GATEWAY_URL='...'` và `$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5174'`. Log/ảnh/trace nằm trong thư mục artifacts được Git bỏ qua.

## Thao tác giao diện đã thử

- Khách chọn ô 30 phút, bấm thanh toán hai lần, xem trạng thái xác nhận và số dư giảm đúng.
- Admin xem ví nhận chung, tìm khách theo email, nạp thêm tiền; khách thấy số dư tăng.
- Chọn ô đã đặt, thấy đúng hai nhóm gợi ý, mỗi nhóm 3, chọn phương án để tiếp tục đặt.
- Đổi lịch với chênh lệch bằng 0, dương và âm; hủy booking và nhận hoàn về ví.
- Admin tạo/sửa sân, giá và chính sách; đặt 3 ô nửa giờ tại quầy bằng ví, check-in, hoàn thành và tải Excel.
- Đăng ký trên màn hình điện thoại, lưu hồ sơ khi số điện thoại trống, đổi mật khẩu, đăng xuất và đăng nhập bằng mật khẩu mới.
- Mô phỏng server đã giữ chỗ nhưng phản hồi bị mất: thử lại dùng cùng ý định, không sinh booking hoặc khoản trừ tiền thứ hai.
- Mở thông báo và đánh dấu đã đọc không mở hộp thoại `alert()` chặn thao tác.

Ảnh thực tế: `artifacts/playwright/payment-before.png`, `payment-success.png`, `admin-wallet.png`, `suggestions.png`, `reschedule-refund-wallet.png`, `court-editor.png`, `mobile-booking.png`.

## Tự review

Đã rà luồng khóa sân/ngày và booking, deadline giữ chỗ, chuyển lịch, bù trừ thanh toán muộn, thứ tự khóa ví/payment, chống xử lý lặp, confirm trước khi đánh dấu outbox và ACK sau transaction. Các bài tích hợp có kiểm tra tranh chấp, rollback, event trùng/đảo phiên bản, job song song, lease hết hạn và publish thất bại.

Các lỗi phát hiện trong quá trình kiểm thử đã được sửa và thử lại: ô giá khi focus nối sai số, ID sân khi lưu, hồ sơ có số điện thoại trống, báo giá cũ khi đổi lựa chọn, retry giữ chỗ sau mất phản hồi, thông báo dùng alert chặn, bảng giá mặc định lấn ưu tiên giờ cao điểm sau nhiều lần sửa, check-in trong khi đang chờ đổi lịch và vòng đời reconnect RabbitMQ.

Mỗi service chỉ dùng Prisma client/database của mình. Report đọc projection trong Report DB, phục hồi bằng snapshot HTTP có version guard. Không có Redis hay cuộc gọi thanh toán bên thứ ba trong stack hoạt động. Rate limit theo instance; lock và idempotency bảo đảm bằng PostgreSQL.

## Giới hạn kiểm chứng

Đây là các kịch bản demo và lỗi cạnh tranh được liệt kê, không phải cam kết mọi tình huống có thể xảy ra đều không có lỗi. SMTP, Google login và push đến thiết bị bên ngoài chưa được cấu hình/thử; thông báo demo dùng in-app. Chuyển lịch sử chuyển khoản ngân hàng thành số dư ví không thuộc phạm vi. Migration trên DB cũ chưa có lịch sử Prisma cần đối chiếu/baseline trước khi áp dụng.

Các account/booking do acceptance test tạo được giữ trong DB demo; sân riêng của bài test được soft-delete. Không reset volume, không push/merge hay triển khai môi trường bên ngoài. Ổ Docker gốc được giữ riêng sau lần khôi phục có sự cho phép của người dùng; dữ liệu demo mới nằm ở volume Compose của dự án.

## Bổ sung: API đặt chồng booking đã thanh toán CONFIRMED

Đã chạy `node --test backend/scripts/confirmed-overlap-api.test.js`: 8/8 test/subtest đạt, exit code 0. Bài test tạo sân và hai khách riêng, giữ 09:00–10:00 ngày 2026-12-26, thanh toán 100.000đ, đợi payment COMPLETED và booking CONFIRMED trước khi thử chồng lịch.

Có 6 request tuần tự: trùng toàn bộ từ chính chủ, trùng toàn bộ từ khách khác, chồng đầu 08:30–09:30, chồng cuối 09:30–10:30, bao phủ 08:30–10:30 và nằm bên trong 09:00–09:30. Sau đó gửi thêm 9 request trùng/chồng song song. Cả 15 đều trả HTTP 409, code SLOT_UNAVAILABLE, message: “Khung giờ vừa được người khác đặt. Vui lòng chọn phương án khác.” Mỗi lỗi có details.alternatives với 3 sameDay và 3 otherDays.

| Giá trị trong fixture     | Trước các request xung đột | Sau các request xung đột |
| ------------------------- | -------------------------- | ------------------------ |
| Booking                   | CONFIRMED, version 3       | CONFIRMED, version 3     |
| Payment                   | COMPLETED                  | COMPLETED                |
| Số dư người đã thanh toán | 400.000đ                   | 400.000đ                 |
| Số dư người thử đặt chồng | 500.000đ                   | 500.000đ                 |
| Ví chung                  | 380.000đ                   | 380.000đ                 |

Assert deep equality toàn bộ booking (gồm reservation/history), payment, ba wallet, ledger hai khách, danh sách booking hai khách và hai ô chiếm sân. Không tạo thêm booking, giữ chỗ hay giao dịch tài chính. Sau khi so sánh xong, chỉ fixture được hủy/hoàn tiền và sân fixture được soft-delete; tài khoản khách test được giữ để tra cứu. Không sửa mã nghiệp vụ.

Log thật: `artifacts/confirmed-overlap-api.log`. Request/response JSON đầy đủ và snapshot trước/sau: `artifacts/confirmed-overlap-api-result.json`. Chạy lại bằng `npm run test:confirmed`, yêu cầu stack Docker ở cổng 3100.

Đã bổ sung Playwright đăng nhập thực tế bằng ba tài khoản Admin/Staff/Customer được ghi trong README, kiểm tra role và các màn hình tương ứng. Không đặt lại mật khẩu hay role của tài khoản đã tồn tại.

Bộ giao diện sau khi khởi động lại Docker đạt **14/14 Playwright** (3,5 phút), gồm ba role dùng tài khoản trong README. Log: `artifacts/playwright-confirmed-role-final.log`. Gateway ready và frontend HTTP 200. Có log không kết nối DB khi Docker mới khởi động và PostgreSQL đang recovery; sau khi `compose up --wait` hoàn tất, các service healthy và không còn lỗi đó trong khoảng theo dõi gần nhất.

Giới hạn máy ở lần kiểm tra này: ổ C còn khoảng **600 MB trống**, pagefile Windows được cấp khoảng 8,4 GB. Không thay đổi pagefile, không xóa dữ liệu hay di chuyển ổ Docker để xử lý dung lượng trong lượt test này. Chức năng demo đạt các bài test, nhưng chưa thể xác nhận vận hành lâu dài ổn định khi thiếu dung lượng ổ hệ thống.
