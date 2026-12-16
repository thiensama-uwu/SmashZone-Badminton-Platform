# Fault isolation và phục hồi giao dịch — 16/12/2026

## Hiện trạng và quyết định

Nguyên nhân lan lỗi: `/ready` trước đây yêu cầu broker kết nối ở mọi service. Gateway còn dò DNS, probe `/ready` rồi chọn instance, nên broker ngắt làm cả HTTP đọc/local transaction bị loại khỏi tuyến. Bộ chọn DNS/round-robin và bài test replica đã được bỏ; Gateway và API Composition gọi trực tiếp URL service cấu hình. Mỗi service chạy một instance. DB riêng và cân bằng tải là hai quyết định độc lập; khóa PostgreSQL và idempotency vẫn cần để bảo vệ request đồng thời/retry.

`hardDeleteUser()` trước đây chỉ gọi Booking → xóa profile → xóa Auth, không có checkpoint. Admin tạo tài khoản dùng compensation DELETE Auth có thể thất bại và bị nuốt lỗi; cập nhật profile/roles cũng có thể dừng giữa chừng. JWT chỉ kiểm tra chữ ký nên tài khoản bị khóa/xóa vẫn có thể ghi bằng token cũ.

Kế hoạch thực hiện: (1) khảo sát các luồng ghi; (2) tách HTTP/messaging và bỏ chọn instance; (3) thêm state machine quản trị tài khoản trong User DB, chặn token/tombstone tại service sở hữu; (4) kiểm thử trên DB/stack riêng; (5) cập nhật Docker demo về một instance và báo cáo bằng chứng. Không thêm service, Redis, coordinator bên ngoài hoặc dịch vụ trả phí.

## Readiness theo đặc thù service

| Service | Điều kiện HTTP | Broker ngắt |
| --- | --- | --- |
| Gateway | Process HTTP | Chuyển tiếp trực tiếp, không probe toàn bộ service |
| Auth | Auth DB | Đăng nhập, session, account vẫn xử lý; sự kiện nằm trong outbox |
| User | User DB; Auth cần cho xác thực/đọc tài khoản | Profile/local writes và worker Saga chạy bằng DB + HTTP; outbox chờ |
| Court | Court DB | Danh sách/giá/vị trí và ghi sân vẫn hoạt động, event lưu cùng transaction |
| Booking | Booking DB; Court cần cho quote/availability | Hold/create lưu được; payment chưa tạo thì giữ PENDING_PAYMENT; cơ chế expiry/reconcile/compensation cũ tiếp tục chạy |
| Payment | Payment DB; đọc User khi xác minh người nhận top-up | Ví vẫn dùng được; chỉ trả payment đã hoàn tất khi debit/credit/outbox đã commit. Booking đợi event hoặc reconciliation thật |
| Notification | Notification DB | Đọc/mark-read dữ liệu đã có; thông báo từ sự kiện mới có độ trễ |
| Report | Report DB và projection đã khởi tạo | Dùng projection cũ, có tính eventual; marker khởi tạo lưu trong Projection giúp restart khi broker ngắt. DB trống/chưa bootstrap: /ready và GET reports trả 503, không xuất báo cáo trống như dữ liệu hoàn chỉnh |

`/ready` trả riêng `messaging: connected/degraded`, Gateway là `not_required`. DB mất kết nối vẫn 503. Compose bỏ broker khỏi điều kiện startup của HTTP services. Outbox chỉ đánh dấu publish sau broker confirm; consumer/inbox commit trước ACK. Giao hàng vẫn là at-least-once; inbox và operation ID bảo vệ tác động nghiệp vụ khỏi xử lý lặp. Không cam kết “exactly once” ở tầng mạng.

## Các luồng ghi xuyên service đã rà soát

| Luồng | Xử lý |
| --- | --- |
| Admin xóa tài khoản | Saga forward recovery mới, tiến trình ở User DB |
| Admin tạo tài khoản và profile | Saga mới; Auth tạo theo operation ID, profile + checkpoint commit cùng User transaction; bỏ compensation xóa Auth không bền vững |
| Admin sửa kết hợp profile và roles | Saga mới; profile/checkpoint cùng transaction, Auth role step idempotent theo Saga ID |
| Admin chỉ đổi roles hoặc chỉ sửa profile | Chỉ một DB sở hữu thay đổi: local transaction + idempotency, không tạo Saga. Khóa/check pending operation tránh ghi đè một Saga đang chạy |
| Register/Google → bootstrap profile, khởi tạo ví | Giữ provisioning qua outbox auth.user_created + bootstrap idempotent/inbox, không thêm Saga. Register event có fullName/phone để fallback không mất tên khách. Profile có thể xuất hiện sau khi đăng ký khi User/broker gián đoạn |
| Booking → payment → confirmation; đổi lịch, hủy/hoàn tiền; thu tiền tại quầy | Giữ state machine/outbox/inbox, operation ID, reconciliation và compensation đã có. Không viết thêm coordinator trùng logic. Timeout HTTP không được tự coi là chưa thu tiền hoặc đã CONFIRMED |
| Nạp tiền đọc profile; Court gọi availability/quote; Report snapshot; Reminder lấy lịch | RPC đọc + ghi trong DB sở hữu hoặc chỉ đọc: không phải transaction ghi xuyên DB, không thêm Saga |
| Notification delivery/reminder | Giữ inbox/outbox/receipt trong DB Notification |

Reminder đang chạy trong Notification service. Thư mục reminder-service cũ không thuộc workspace/Compose vận hành hiện tại, không được đưa thêm vào kiến trúc.

## Saga tài khoản

Chỉ tạo Saga khi một thao tác thực sự ghi nhiều service. Đổi riêng vai trò ghi Auth DB; sửa riêng profile ghi User DB. Hai nhánh này giữ idempotency và khóa ngăn ghi đè tiến trình đang chạy, không tạo hàng Saga. Một PATCH kết hợp profile và vai trò mới chạy UPDATE Saga.

`user_sagas` nằm trong User DB, lưu kind, target, actor, key/hash request, step, status, attempts, nextAttemptAt, lastError và result. Mỗi bước dùng advisory transaction lock. Cùng transaction chứa thay đổi local và checkpoint; RPC đích có khóa/idempotency riêng. Sau crash, worker đọc các hàng PENDING đến hạn và tiếp tục. Backoff 1/2/4/… giây, tối đa 60 giây; lỗi tạm thời không bị bỏ sau một số lần cố định. Payload tạo tài khoản chỉ chứa password hash và được xóa khi hoàn tất/lỗi terminal, không trả ra status API.

Xóa: **khóa Auth + revoke refresh sessions → đặt fence ở Payment → fence và ẩn danh Booking → xóa profile → xóa Auth**. Checkpoint chỉ tiến khi bước xác nhận thành công. Auth DELETE trả thành công khi user đã vắng mặt; lock/upsert và anonymize lặp không tạo thêm tác động; auth create/roles dùng operation ID. RPC thành công nhưng response mất sẽ được gọi lại an toàn.

Auth kiểm tra trạng thái hiện tại cho token đã cấp; Gateway và middleware tại service kiểm tra Auth, dùng roles hiện tại. Auth service kiểm tra local để tránh tự gọi HTTP vòng lại. Khi Auth gián đoạn, thao tác bảo vệ bằng tài khoản fail closed; HTTP public như danh sách sân vẫn dùng được. Đây là dependency an ninh cần thiết, độc lập với RabbitMQ.

Fence Booking/Payment dùng transaction/advisory lock cùng các thao tác ghi. Các thao tác đã lấy khóa trước fence được xử lý trước; thao tác sau fence bị chặn. Booking mới không lọt vào sau khi quét ẩn danh, sự kiện auth.user_created đến muộn không tạo lại profile/ví. Các event settlement/refund đã tồn tại vẫn được xử lý; xóa tài khoản không xóa wallet/ledger/payment hoặc giả vờ hoàn tiền. Tài khoản đang xóa không được tiếp tục sử dụng ví.

DELETE trả 204 khi đã hoàn tất, 202 kèm operationId khi còn dang dở; gọi lại cùng user dùng lại Saga. CREATE/PATCH hỗ trợ `Idempotency-Key`; retry cần giữ cùng key/nội dung. Request khác với key cũ trả 409. Trạng thái xem tại `GET /admin/users/operations/:operationId` (admin). UI admin hiển thị “đang xử lý/đang xóa”, không báo đã xóa khi mới nhận 202. Khóa intent frontend giữ qua lỗi transport/pending để retry không tạo thao tác mới.

Lỗi dữ liệu 4xx/xung đột ở bước đầu chưa có thay đổi xuyên service kết thúc FAILED và trả 409. Nếu đã có tác động không đảo ngược, Saga giữ PENDING và báo lastError để vận hành xử lý nguyên nhân rồi tiếp tục; không tự xóa dữ liệu để “rollback”. Không có màn hình chỉnh payload Saga hoặc SLA retry trong phạm vi demo này.

## Kiểm thử

Integration dùng PostgreSQL cổng 55432 với các DB `*_integration_db`. Fault-injection/API/UI dùng project Compose **smashzone-resilience**, PostgreSQL riêng cổng 55434, broker riêng 5675/15675, Gateway 3190, frontend 5194. Không dừng RabbitMQ hay xóa dữ liệu của stack demo 3100/5174 để thử lỗi. Compose override mở cổng localhost Booking/Payment chỉ cho test trực tiếp token cũ, không áp dụng lên demo.

| Kiểm tra | Kết quả hiện có | Log artifacts |
| --- | --- | --- |
| Unit | 45/45 | saga-unit-complete.log |
| Integration hồi quy + Saga | Lượt đầy đủ 27/27; sau tinh gọn chạy riêng 8/8 ca Saga, gồm local-only không tạo Saga, xung đột phone, rollback checkpoint và email trùng | resilience-integration-complete.log, resilience-saga-final-validated.log |
| Ngắt broker/recovery và restart Saga qua HTTP thật | 6/6 | resilience-api-final.log, resilience-api-result.json |
| API tìm lịch thay thế | 14/14 | resilience-alternatives-verified.log |
| API CONFIRMED overlap và vị trí sân | 15/15 (8 + 7) | resilience-overlap-location-verified.log |
| Playwright | Lượt đầy đủ 25/25; chạy lại riêng 2 ca account sau tinh gọn | resilience-playwright.log, saga-playwright-final.log |
| Frontend lint/build | Đạt | resilience-lint-final.log, resilience-frontend-build.log |

Fault test thực tế dừng RabbitMQ, kiểm tra readiness của cả 7 service, đọc courts/profile/wallet/notifications/report, ghi sân và tạo booking. Payment chưa có thì booking vẫn PENDING_PAYMENT, số dư chưa đổi, outbox còn pending. Restart Booking và Report khi broker đang tắt vẫn phục vụ HTTP từ DB/projection đã có. Bật broker tạo payment từ event tồn, trả tiền lặp vẫn một transfer và booking CONFIRMED thật. Sau đó dừng Booking, DELETE trả 202/checkpoint 2/Auth DELETING; access token cũ trực tiếp Payment và refresh token thật bị chặn. Dừng/khởi động lại User service, bật Booking và quan sát Saga COMPLETED; lịch thanh toán giữ CONFIRMED, ẩn danh một lần và số dư giữ đúng. DELETE retry ba lần không tạo thêm event xóa.

Playwright kiểm tra admin thấy thông báo đang xử lý khi DELETE trả 202, danh sách/chi tiết ghi “Đang xóa tài khoản”, token cũ không ghi được và tài khoản biến mất sau khi đích phục hồi. Có ảnh `artifacts/playwright/saga-delete-pending.png`. Bài role kiểm tra token staff đã cấp bị mất quyền sau khi đổi về customer; PATCH profile riêng retry cùng key vẫn hoàn tất bình thường. Các ca cũ tiếp tục kiểm tra đủ ba role, bản đồ, bộ lọc/pagination, mobile, profile/password, hold retry, ví/nạp tiền, đổi lịch theo chênh lệch và hoàn tiền.

Integration dùng repository thật trên các DB tách biệt, giả lập biên RPC để làm mất response **sau khi đích đã commit** ở từng bước khóa/xóa, block ví, anonymize, tạo Auth và đổi roles. Kiểm tra event cũ không phục hồi profile, outbox/history không bị tạo lặp. Các vòng race trong mỗi test vẫn giữ concurrency; runner chạy tuần tự các file để tránh tranh pool/system-wallet giữa hai suite độc lập. Các lượt fail trước sửa/fixture được giữ, không tính là PASS. Lượt HTTP đầu có lỗi tên trường status của probe, các lượt hồi quy đầu vướng sân QA chưa dọn và rate limit; đã sửa fixture và chạy từng lượt theo giới hạn, không nâng rate limit production để qua test.

## Chạy lại

```powershell
npm run test:unit
docker compose -f infra/docker-compose.test.yml up -d postgres --wait
npm run test:integration
docker compose --env-file artifacts/resilience.env -p smashzone-resilience -f infra/docker-compose.yml -f infra/docker-compose.resilience.yml up -d --build --wait
node --test backend/scripts/resilience-api.test.js
$env:GATEWAY_URL='http://127.0.0.1:3190'
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5194'
npm run test:ui
```

`artifacts/resilience.env` chỉ chứa JWT_SECRET/REFRESH_SECRET/INTERNAL_SERVICE_TOKEN cho test. Trên máy mới tạo ba giá trị riêng trước khi chạy, không dùng cấu hình demo/sản xuất. Fixture dùng tên/ID riêng, xóa mềm sân qua API sau test; tài khoản QA và lịch sử tiền demo có thể được giữ để kiểm tra. Bản report/project phat chưa được push trong lượt sửa này.

## Áp dụng tại máy demo

Đã build image chuẩn từ Dockerfile của dự án, đối chiếu SHA-256 các file production với image và kiểm tra file service-discovery cũ không còn trong filesystem image. Bản vá cuối chỉ cập nhật User repository/Saga và OpenAPI trên base image đó. DB migration 0003 ở Auth/User/Booking/Payment là bổ sung; các migration cũ giữ nguyên checksum. Job bootstrap ghi “Existing data retained; demo seed skipped”.

Demo 3100/5174 đã được khởi động từ thư mục gốc ổ D, dùng một instance cho mỗi service. Hai image trước sửa được giữ bằng tag `before-saga-20261216`. Kiểm tra trước/sau nâng cấp có 53 hàng ví (gồm ví chung), tổng 27.050.000đ giữ nguyên; đây là đối chiếu số lượng/tổng số dư, không thay thế test từng giao dịch ở stack riêng. Bằng chứng: `saga-demo-wallet-before.txt`, `saga-demo-wallet-after.txt`, `saga-demo-final-health.json`, `saga-demo-start.log`.

Kiểm tra cuối: 11 container demo đang chạy, mỗi service nghiệp vụ đúng một instance; tất cả container có healthcheck đều healthy, frontend HTTP 200. Gateway ready, đăng nhập admin, đọc tài khoản/sân và OpenAPI Saga đều trả 200. Bảy hash source quan trọng khớp container đang chạy, file balancer cũ vắng mặt (`saga-final-source-hashes.json`, `saga-final-state.json`). Đã xem ảnh pending Saga. Stack fault-injection và PostgreSQL integration đã dừng sau kiểm tra, giữ volume/bằng chứng; không reset dữ liệu. `git diff --check` đạt. Nhánh làm việc là phat, chưa commit/push thay đổi mới.

Các giới hạn còn lại: Report vẫn eventual consistency; Auth không khả dụng thì API cần xác thực fail closed để không cho token đã khóa tiếp tục ghi. Saga giữ pending/lastError cho lỗi lâu dài sau bước không thể đảo ngược, cần xử lý nguyên nhân vận hành; không có UI chỉnh payload Saga. Google/SMTP bên ngoài không được cấu hình/thử trong lượt này. Không có giao dịch tiền thật hay push/merge Git.
