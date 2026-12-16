# SmashZone — đặt sân cầu lông

Bản demo dùng 7 service nghiệp vụ, API Gateway, PostgreSQL riêng cho từng service và RabbitMQ. Đặt sân theo bước **30 phút**; thanh toán bằng **số dư demo**. Mỗi tài khoản được cấp **500.000đ một lần**, admin có thể nạp thêm và tiền thanh toán đi vào **ví nhận chung**.

## Chạy bằng Docker

Đã kiểm tra với Node.js 24 và Docker Desktop. Các cổng của bản Docker tách khỏi môi trường phát triển/test.

```powershell
node scripts/init-local-env.mjs
docker compose --env-file .env -f infra/docker-compose.yml up -d --build --wait
```

Mở **http://localhost:5174**. Gateway ở `http://localhost:3100`; RabbitMQ Management ở `http://localhost:15674` (`guest` / `guest`). Khi database còn trống, job `db-setup` chạy migration và tạo admin, nhân viên, 4 sân mẫu. Khi đã có dữ liệu, job giữ dữ liệu và bỏ qua seed.

| Role     | Tài khoản demo             | Mật khẩu       |
| -------- | -------------------------- | -------------- |
| Admin    | `admin@badminton.local`    | `Password@123` |
| Staff    | `staff@badminton.local`    | `Password@123` |
| Customer | `customer@badminton.local` | `Password@123` |

Admin và Staff được tạo khi seed DB trống. Tài khoản Customer cố định trên máy này đã được tạo qua API và đăng nhập kiểm chứng bằng Playwright; máy/volume mới có thể đăng ký tài khoản khách qua giao diện.

Khách hàng đăng ký bằng email ở giao diện. Thử đặt sân ở ngày tương lai, chọn các ô 30 phút, bấm tiếp tục và **xác nhận thanh toán bằng số dư**. Admin xem tiền nhận/nạp tại **Số dư và nạp tiền**. Không cần API key hay giao dịch thanh toán thật.

Đổi lịch: chênh lệch dương cần thanh toán thêm; bằng 0 đổi ngay; âm hoàn về số dư. Lịch cũ được giữ cho đến khi lịch mới hoàn tất. Mặc định hoàn 100% khi hủy trước ít nhất 24 giờ; đổi lịch trước ít nhất 6 giờ. Chính sách được chụp lại tại booking, admin có thể sửa cho các booking mới.

## Tìm lịch thay thế (bản cập nhật 12/12/2026)

Trong trang Đặt sân, chọn sân/ngày rồi bấm **Tìm lịch thay thế** (không cần chọn ô giờ trước). Form cho chọn giờ mong muốn theo bước 30 phút và một hoặc nhiều kiểu:

- **Đổi sân:** cùng ngày/giờ, bán kính 2/5/10 km quanh sân gốc, mặc định 5 km; xếp khoảng cách rồi giá.
- **Đổi ngày:** cùng sân/giờ, tìm 1–7 ngày sau ngày đã chọn, mặc định 7; ưu tiên ngày gần nhất.
- **Đổi giờ:** cùng sân/ngày, giữ nguyên thời lượng/cấu trúc khoảng đã chọn; mặc định trong giờ hoạt động của sân, khách có thể thu hẹp; ưu tiên giờ gần nhất.

Ba checkbox kết hợp theo OR. Mỗi tab chỉ hiện 3 đề xuất; Xem thêm/Trang trước tải trang từ server, không tải toàn bộ danh sách về trình duyệt. Chọn đề xuất điền đúng sân/ngày/giờ và tạo link có thể tải lại. Tìm kiếm không giữ chỗ, không tạo booking, không trừ số dư. Nếu lịch vừa bị chiếm, bước giữ chỗ sẽ từ chối và cho tìm lại.

Bốn sân mẫu dùng tên **Sân Demo A–D**, tọa độ cố định trong `backend/prisma/demo-courts.js`, địa chỉ/ảnh minh họa được ghi rõ giả lập. Marker chỉ nằm trong ứng dụng, không đăng địa điểm lên bản đồ công cộng. Khoảng cách tính theo đường thẳng từ tọa độ; việc tìm kiếm không gọi dịch vụ geocoding hay xin vị trí khách.

Bootstrap chỉ cập nhật các ID mẫu đã biết còn mang tên cũ/tên demo, không reset dữ liệu, ví hay booking. Chạy lại không ghi đè tọa độ đã được admin sửa. Sân khác thiếu tọa độ không được coi là trong bán kính; nếu sân gốc thiếu tọa độ, nhóm đổi sân có cảnh báo, các nhóm khác vẫn chạy. Endpoint mới: `POST /bookings/alternatives`; `/bookings/suggestions` cũ vẫn dùng cho tương thích và đổi lịch.

Chạy kiểm thử HTTP: `node --test backend/scripts/alternative-search-api.test.js`. Playwright: `npm run test:ui -- tests/booking-alternatives.spec.ts` với các URL Docker như hướng dẫn bên dưới.

## Kiến trúc theo 10 slide

Từ bản sửa 16/12/2026, mỗi service chạy **một instance**. Gateway gọi URL service trực tiếp; bộ dò DNS/probe readiness/chọn luân phiên instance đã được bỏ. `/ready` kiểm tra HTTP/DB riêng với trạng thái messaging, nên RabbitMQ ngắt không chặn toàn bộ HTTP. Outbox giữ sự kiện cho đến khi phát được; các bước thanh toán/hoàn tiền chưa hoàn tất vẫn giữ trạng thái chờ.

Quản trị tạo/sửa/xóa tài khoản dùng tiến trình lưu trong User DB. Xóa khóa tài khoản và token cũ trước, rồi tự tiếp tục các bước còn dang dở sau lỗi/restart. HTTP 202 là đang xử lý, 204 là xóa xong; admin có thể xem `GET /admin/users/operations/:operationId`. Xem [phân tích, quyết định kiến trúc và bằng chứng kiểm thử](backend/docs/fault-isolation-sagas-2026-12-16.md).

Các nhánh SePay/QR/webhook trong slide được thay bằng ví theo quyết định đã chốt; tìm lịch thay thế được mở rộng thành ba nhóm độc lập theo các bộ lọc khách chọn.

```mermaid
flowchart LR
  UI[React SPA] --> GW[API Gateway]
  GW --> Auth[Auth]
  GW --> User[User]
  GW --> Court[Court]
  GW --> Booking[Booking]
  GW --> Payment[Payment / Wallet]
  GW --> Notification[Notification / Reminder job]
  GW --> Report[Report / CQRS]
  Court -->|operating windows| Booking
  Booking -->|quote / policy| Court
  Auth & User & Court & Booking & Payment & Notification -->|transactional outbox| MQ[RabbitMQ]
  MQ -->|inbox / local transaction| Booking & Payment & Notification & Report
  Report --> RDB[(Report DB)]
```

| Slide | Phần thực hiện                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 7 service nghiệp vụ; mỗi service có Prisma client, database và tài khoản PostgreSQL riêng. Gateway ghép dữ liệu qua HTTP.                                                                                                 |
| 2     | Validation → giới hạn request trong từng instance → JWT → phân quyền → định tuyến → DNS → chọn instance `/ready` → reverse proxy có timeout. Không tự thử lại POST khi kết quả chưa rõ.                                   |
| 3     | Booking có route/controller/service/repository/domain, lịch sử, inbox/outbox, job hết hạn và đối soát.                                                                                                                    |
| 4     | Court gửi operating windows; Booking merge các khoảng chiếm sân còn hiệu lực rồi tìm phần trống. Lỗi kết nối không được hiểu thành sân trống.                                                                             |
| 5     | Hold và create là hai request. PostgreSQL advisory lock theo sân/ngày, kiểm tra giao nhau `[start,end)`, ghi booking/reservation/history/outbox trong một transaction.                                                    |
| 6     | `booking.created` tạo payment PENDING qua inbox. Người dùng xác nhận trả bằng ví; trừ ví khách + cộng ví chung + ledger + payment/outbox cùng transaction. Booking xác nhận khi nhận sự kiện và kiểm tra lại reservation. |
| 7     | Hủy giải phóng sân trong transaction; hoàn bất đồng bộ theo operation ID. Thanh toán muộn tạo yêu cầu bù trừ và không chiếm lại sân.                                                                                      |
| 8     | Đổi lịch khóa cả sân/ngày cũ và mới, giữ lịch cũ. Có deadline, hủy yêu cầu và rollback giữ chỗ mới khi thất bại/hết hạn.                                                                                                  |
| 9     | Merge + gap detection, overlap, heap top-k; tìm ba nhóm thay thế theo bộ lọc, tối đa 3 kết quả mỗi trang, bán kính mặc định 5 km và tối đa 7 ngày kế tiếp.                                                                |
| 10    | Outbox có lease/claim, publisher confirm; inbox cùng transaction với tác động nghiệp vụ; retry 1/5/15 giây, DLQ và replay. Report chỉ truy vấn database riêng, có version guard và rebuild qua snapshot HTTP.             |

`backend/booking-service/src/domain` chứa thuật toán; `backend/court-service/src/domain` tính giá theo từng đơn vị 30 phút từ bảng giá giờ, làm tròn VND và áp dụng phụ thu 10.000đ/30 phút trong khoảng 19–22h. Server trả báo giá cuối cùng. Giờ nghiệp vụ là `Asia/Ho_Chi_Minh`.

Không dùng Redis. Nhắc lịch chạy trong Notification; thư mục `backend/reminder-service` cũ không nằm trong workspace/chương trình khởi động. Các bảng lịch sử thanh toán cũ được giữ lại; tích hợp SePay và các endpoint chuyển khoản/hoàn ngân hàng đã được gỡ. Việc chuyển số liệu thanh toán ngân hàng lịch sử thành số dư ví không nằm trong bản demo này.

## Phát triển và kiểm thử

```powershell
npm ci
npm --prefix frontend ci
node scripts/init-local-env.mjs
npm run prisma:generate
docker compose -f infra/docker-compose.test.yml up -d --wait
npm run db:migrate
npm run db:seed
npm run dev
```

Mở `http://localhost:5173`. Seed chỉ chạy trên database trống. `scripts/stop-dev.ps1` chỉ dừng các process thuộc worktree được ghi trong `artifacts/runtime/pids.json`.

```powershell
npm run test:unit
npm run test:integration
npm run test:migrations
npm run test:broker
npm run test:api
npm run test:confirmed
npm run test:ui
npm --prefix frontend run lint
npm --prefix frontend run build
```

Integration runner tạo database `*_integration_db` riêng trên PostgreSQL test cổng 55432; không dùng chung database với demo. Bài thử RabbitMQ tạo vhost riêng. Test API và Playwright cần stack đang chạy, tạo tài khoản/booking demo thật. Playwright dùng Chromium; cài bằng `npx playwright install chromium` nếu chưa có. Có ảnh và trace trong `artifacts/playwright` và `frontend/test-results`.

Để kiểm tra frontend Docker, đặt `PLAYWRIGHT_BASE_URL=http://127.0.0.1:5174` và `GATEWAY_URL=http://127.0.0.1:3100` khi chạy `npm run test:ui`.

Kiểm thử migration: `node --env-file=.env --test backend/scripts/migrations.test.js`; cần `psql` (Windows có thể đặt `TEST_PSQL_BIN`). Bài thử kiểm tra schema mới và giữ các bản ghi cũ trên database tạm.

## Vận hành demo

- `/health` kiểm tra process, `/ready` kiểm tra database/broker và khởi tạo projection, `/metrics` cung cấp số liệu Prometheus.
- Report có độ trễ đồng bộ qua sự kiện. Admin có thể gọi `POST /reports/rebuild` để bổ sung projection từ snapshot; phiên bản cũ không ghi đè phiên bản mới.
- Replay DLQ: `node --env-file=.env backend/scripts/replay-dlq.js <original-queue> [limit]`. Script chỉ chấp nhận queue trong topology, publish có confirm rồi mới ACK bản trong DLQ. Inbox và operation ID vẫn bảo vệ các tác động lặp lại.
- Mỗi service chạy một instance. Lock/idempotency tiếp tục dùng PostgreSQL để bảo vệ giao dịch và retry.
- Migration `0001_baseline` tương ứng schema cũ, `0002_booking_wallet` là thay đổi bổ sung. Database cũ chưa có lịch sử Prisma migration cần đối chiếu schema và baseline trước khi deploy; không dùng `db push --accept-data-loss` hay tự xóa volume.
- Email khôi phục mật khẩu và Google login chỉ hoạt động khi có cấu hình tương ứng. Giao diện demo hiển thị trạng thái chưa bật; không cung cấp OTP thử hoặc gửi thanh toán ra bên ngoài.

Không push/merge/deploy lên môi trường bên ngoài từ quá trình này.

## Kết quả kiểm chứng ngày 11/12/2026

Đã chạy đạt 30 unit, 20 integration trên PostgreSQL 16, 7 migration, 1 RabbitMQ recovery, 1 API end-to-end, 1 kiểm tra hai instance Booking/Payment và 11 kịch bản Playwright trên Docker. Đã chạy lại 3 kiểm tra route với assertion lỗi JavaScript/API và 1 kiểm tra chọn ô trên điện thoại. ESLint, Vite build, Docker build và bootstrap giữ dữ liệu đều đạt. Xem [báo cáo kiểm chứng và giới hạn](backend/docs/verification-2026-12-11.md).

Mỗi service chạy một instance; Gateway chuyển tiếp trực tiếp đến URL cấu hình, không dò DNS/chọn luân phiên instance.

Bổ sung kiểm chứng: `npm run test:confirmed` đạt 8/8 test/subtest, 15 request API đặt trùng/chồng lên booking đã thanh toán CONFIRMED đều trả 409 SLOT_UNAVAILABLE; booking/payment/wallet/ledger không đổi. Bộ Playwright mới nhất đạt 14/14, gồm đăng nhập và mở màn hình theo cả ba role. Log mới: `artifacts/confirmed-overlap-api.log` và `artifacts/playwright-confirmed-role-final.log`.

Trên máy hiện tại đã có image và .env, sau khi mở Docker Desktop có thể khởi động mà không build lại:

```powershell
docker compose --env-file .env -f infra/docker-compose.yml up -d --no-build --wait
```

Chờ lệnh hoàn tất rồi mở http://localhost:5174. Docker chạy cả frontend/backend/PostgreSQL/RabbitMQ. Mã bản mới nằm trong worktree `C:\Users\USER\.codex\worktrees\smashzone-wallet\SmashZone-Badminton-Platform`.

Kiểm chứng nâng cấp 12/12/2026: đạt **38 unit, 20 integration, 14 API tìm kiếm, 8 API chống đặt chồng CONFIRMED và 19 Playwright**, cùng ESLint/build. Xem [báo cáo tính năng tìm lịch thay thế](backend/docs/alternatives-verification-2026-12-12.md) để biết dữ liệu, phạm vi và log thực tế.

Sửa quản lý vị trí sân 12/12/2026: lưu được ảnh tĩnh `/courts/default-court.svg`; thêm sân bắt buộc địa chỉ và điểm bản đồ, sửa vị trí phải gửi đủ địa chỉ/tọa độ. Trong form, bấm **Tìm địa chỉ** rồi chọn kết quả hoặc chọn điểm trên bản đồ; gõ lại địa chỉ sẽ bỏ tọa độ cũ. Đạt 44 unit, 20 integration, 7 API vị trí, 23 API hồi quy, 19 ca Playwright hồi quy và 4 ca Playwright vị trí mới. Xem [báo cáo vị trí sân](backend/docs/court-location-verification-2026-12-12.md) để biết kết quả từng lượt và phạm vi dùng geocoding thật/giả lập.
