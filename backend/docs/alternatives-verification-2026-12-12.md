# Tìm lịch thay thế — cập nhật 12/12/2026

## Hành vi đã triển khai

Nút Tìm lịch thay thế nằm gần phần chọn ngày/giờ và dùng được khi chưa chọn ô. Form có giờ bắt đầu/kết thúc theo bước 30 phút, ba checkbox bật sẵn và điều kiện riêng:

| Nhóm     | Phạm vi                                                                                                       | Mặc định              | Xếp hạng                                                |
| -------- | ------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------- |
| Đổi sân  | Sân khác, đúng ngày và các khoảng giờ gốc; bán kính 2/5/10 km từ sân gốc                                      | 5 km                  | Khoảng cách đường thẳng, tổng giá, ID để ổn định thứ tự |
| Đổi ngày | Giữ sân và giờ, 1–7 ngày sau ngày đã chọn                                                                     | 7 ngày                | Ngày gần nhất                                           |
| Đổi giờ  | Giữ sân/ngày, dịch toàn bộ mẫu khoảng giờ theo bước 30 phút; nằm trọn trong khoảng chấp nhận và giờ hoạt động | Giờ hoạt động của sân | Độ lệch giờ bắt đầu nhỏ nhất, sau đó giờ sớm hơn        |

Các nhóm kết hợp OR. Không tạo phương án thay đổi đồng thời cả sân lẫn ngày/giờ. Giữ nguyên thời lượng và các khoảng rời nếu khách không đổi giờ bắt đầu/kết thúc trong form. Mỗi tab hiển thị tối đa 3 kết quả; Xem thêm/Trang trước gửi request trang mới tới server. Chuyển tab giữ trang riêng của nhóm. Chỉnh điều kiện hủy request cũ, xóa kết quả cũ và đặt lại phân trang. Không chọn nhóm nào thì nút tìm bị khóa.

Chọn đề xuất điền sân/ngày/giờ và cập nhật link có thể mở lại. Báo giá được tính lại từ Court khi tiếp tục đặt; tìm kiếm không tạo hold/payment và không thay đổi ví. Nếu người khác đã giữ chỗ, bước hold trả 409 SLOT_UNAVAILABLE, cập nhật lịch và cho khách tìm lại.

## Dữ liệu bản đồ

`backend/prisma/demo-courts.js` định nghĩa bốn tọa độ cố định cho Sân Demo A–D. Tên, địa chỉ mô phỏng và ảnh minh họa không đại diện cơ sở kinh doanh thật. Nền bản đồ là OpenStreetMap; marker chỉ xuất hiện trong ứng dụng.

Court sở hữu dữ liệu vị trí, giờ hoạt động và tính giá. Booking đọc context qua HTTP nội bộ và kiểm tra reservation trong DB riêng của Booking; không đọc DB Court. Khoảng cách tính bằng Haversine trên server, không gọi geocoding và không cần vị trí điện thoại khách. Sân thiếu tọa độ không được coi là trong bán kính; nếu sân gốc thiếu tọa độ thì trả cảnh báo cho nhóm đổi sân, các nhóm khác vẫn tìm được.

Không thêm migration schema vì đã có cột tọa độ. Bootstrap cập nhật đúng các ID mẫu có tên cũ/tên demo và giữ booking/ví/bảng giá. Bước này có guard DEMO_MODE, bỏ qua sân bị xóa hoặc đã đổi tên, giữ tọa độ admin đã chỉnh, chạy lại không đổi dữ liệu/phiên bản. Khi sửa metadata có ghi outbox/version để Report theo kịp.

## Kiểm chứng thực tế

| Kiểm tra                           | Kết quả                                  | Log                                                                                    |
| ---------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------- |
| Unit/thuật toán/contracts          | 38/38 đạt                                | `artifacts/alternatives-unit-final.log`                                                |
| PostgreSQL integration tách DB     | 20/20 đạt                                | `artifacts/alternatives-integration.log`                                               |
| HTTP API tìm lịch mới              | 14/14 test/subtest đạt                   | `artifacts/alternatives-api-final.log`                                                 |
| HTTP API chống đặt chồng CONFIRMED | 8/8 test/subtest đạt, 15 request bị chặn | `artifacts/alternatives-confirmed-regression.log`                                      |
| Playwright toàn bộ bản cuối        | 19/19 đạt, exit 0                        | `artifacts/alternatives-playwright-final.log`                                          |
| Demo locations chạy lại            | Đạt, dữ liệu và phiên bản giữ nguyên     | `artifacts/alternatives-demo-idempotence.log`                                          |
| Docker build/start                 | Đạt                                      | `artifacts/alternatives-release-build.log`, `artifacts/alternatives-release-start.log` |

Bài HTTP dùng PostgreSQL/RabbitMQ/Gateway thật trong stack demo Docker, tạo 14 sân riêng: 10 sân gần, sân gốc, sân xa, sân thiếu tọa độ và sân ngừng hoạt động. Có lịch CONFIRMED đã thanh toán ở sân gốc và hold chồng một phần ở sân gần nhất. Thử cả 7 tổ hợp checkbox, phân trang hết danh sách, radius/horizon/time window, nhóm rỗng, thiếu tọa độ, input sai, không có JWT và gợi ý bị chiếm sau tìm kiếm.

Assert so sánh booking, payment, các ví, ledger và lịch sử của fixture trước/sau tìm kiếm. Dữ liệu request/response và snapshot ở `artifacts/alternative-search-api-result.json` (không chứa JWT). Unit test còn đối chiếu các trang với danh sách sắp xếp đầy đủ, kiểm tra tọa độ 0, khoảng cách một cung 1 độ, bảo toàn khoảng rời và xếp giá khi bằng khoảng cách.

Playwright dùng Chromium trên frontend 5174 và Gateway 3100. Phạm vi mới gồm marker của cả bốn sân giả lập, checkbox 0/1/2/3 nhóm, mặc định, tab, tối đa 3 kết quả hiển thị, tải trang qua HTTP, lọc hẹp, lỗi input, chọn từng nhóm và tải lại link, mobile không tràn ngang, lỗi mạng có retry, phản hồi cũ bị hủy và hold 409 sau khi gợi ý vừa bị chiếm. Các bài cũ vẫn kiểm tra đăng nhập đủ ba role, hồ sơ, đặt sân, nạp/trừ/hoàn tiền, đổi lịch, check-in/complete và tải Excel.

Trong lượt hồi quy đầu, trang admin chỉ tải 20 bản ghi cũ nên không thấy sân vừa tạo khi có nhiều sân đã xóa mềm. Đã sửa tìm kiếm/sắp xếp/phân trang ở server và nối điều khiển trang trong giao diện; không bỏ assertion bị lỗi. Lượt đầu được giữ ở `artifacts/alternatives-playwright.log`.

## Chạy lại

```powershell
npm run test:unit
npm run test:integration
node --test backend/scripts/alternative-search-api.test.js
node --test backend/scripts/confirmed-overlap-api.test.js
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5174'
$env:GATEWAY_URL='http://127.0.0.1:3100'
npm run test:ui
```

Integration cần PostgreSQL test cổng 55432 và không dùng DB demo. HTTP/UI cần stack demo ở 3100/5174. Fixture chỉ hủy/hoàn booking riêng và xóa mềm sân riêng sau khi test; không reset volume hay xóa dữ liệu người dùng.

## Giới hạn

Khoảng cách là đường thẳng, không phải quãng đường/thời gian chạy xe. Kết quả là ảnh chụp lúc tìm, không giữ chỗ; danh sách có thể thay đổi khi phân trang do người khác đặt/hủy. Bước hold và transaction tiếp tục là lớp bảo vệ cuối. Nền bản đồ cần mạng để tải tile; thuật toán tìm kiếm dùng tọa độ trong DB nên độc lập với tile/geocoding. Không có paid API, push/merge hay triển khai bên ngoài trong lượt này.

Lượt Playwright cuối hoàn tất 19/19 trong 5,1 phút, không skip. Đã xem ảnh `alternatives-tabs.png`, `alternatives-mobile.png`, `demo-map.png` trong `artifacts/playwright`; marker có đúng tên và nhãn mô phỏng. ESLint và `git diff --check` đạt. Stack giữ hai Booking và hai Payment instance; PostgreSQL test đã dừng sau kiểm tra.

Giới hạn máy: ổ C còn khoảng 0,8 GB ở cuối lượt chạy; dung lượng trống thấp vẫn là rủi ro khi chạy Docker lâu. Không dọn dữ liệu người dùng, reset volume hoặc thay cấu hình ổ đĩa trong lượt nâng cấp tính năng này.
