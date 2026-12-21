# Truy vết, lỗi và phục hồi SmashZone

Ngày thực hiện: 20/12/2026. Nhánh local: `phat`. Không push/merge trong nhiệm vụ này.

## Khảo sát và nguyên nhân

Phạm vi: Gateway; Auth/User/Court/Booking/Payment/Notification/Report; shared libraries; entrypoint; Compose; các màn hình dùng dữ liệu tổng hợp và lỗi API. Thư mục reminder-service cũ không chạy trong Compose/workspace hiện tại; nhắc lịch đang thuộc Notification.

| Vấn đề xác nhận trong source trước sửa | Ảnh hưởng |
| --- | --- |
| Correlation chỉ gắn từng request, nhiều HTTP call và enqueue không truyền ID | Mất liên kết ở Auth check, consumer, tác vụ nền và Saga sau restart |
| Saga không lưu correlation trong DB | Worker mới không khôi phục được luồng ban đầu |
| Error handler trả nguyên message/details; Gateway chuyển tiếp JSON lỗi thẳng | Có thể lộ lỗi DB/stack/chi tiết upstream |
| Logger thiếu context, Morgan nhét access log text vào JSON; entrypoint dùng console/debug | Khó tìm kiếm và đối chiếu log |
| Consumer retry mọi lỗi, kể cả JSON/contract lỗi | Tốn retry và làm nhiễu |
| Một số event dùng bookingId trong filter nhưng không kiểm tra bắt buộc | Thiếu ID có thể làm filter Payment rộng hơn dự kiến |
| DLQ replay không yêu cầu mandatory routing | Có nguy cơ ack DLQ dù đích không nhận được |
| /schedule bắt lỗi reservations thành items rỗng | Có thể trình bày dữ liệu lịch không đầy đủ |
| Enrichment và thống kê nổi bật âm thầm dùng dữ liệu rỗng/0 | Client không biết thông tin bị thiếu |
| Report chỉ một số response ghi eventual; frontend không luôn cảnh báo dữ liệu cũ/thiếu | Số liệu có thể bị hiểu nhầm là đã đồng bộ |
| Chưa có nơi tập trung log; Docker log chưa giới hạn toàn bộ container | Khó điều tra và tăng sử dụng đĩa |

## Lựa chọn và đánh đổi

1. Dùng AsyncLocalStorage của Node, không thêm SDK tracing/vendor. Request nhận x-request-id hoặc x-correlation-id hợp lệ (1–128 ký tự chữ/số/._:-); thiếu/sai thì sinh ID mới. Response trả hai header, lỗi giữ correlation_id tương thích frontend.
2. HTTP client tự truyền correlation/operation từ context. Consumer tạo context từ envelope; retry/replay giữ nguyên body, event_id và correlation_id. Enqueue lấy ID từ context khi caller không truyền. Outbox cũ thiếu correlation dùng eventId ổn định.
3. Migration User 0004 chỉ thêm correlation_id nullable. Saga lưu correlation lúc nhận; worker khôi phục correlation + operationId = Saga ID ở từng bước. Saga cũ thiếu ID dùng Saga ID làm fallback. Không đổi checkpoints, retry, forward recovery hay idempotency.
4. Logger JSON chung: timestamp, level, service, message; correlationId/eventId/operationId/errorCode khi có ngữ cảnh. Bỏ log form liên hệ, body, payload, credential, OTP/token; xử lý vòng lặp và Error.cause. Log lỗi nội bộ có stack/cause; 4xx dự kiến dùng warn. Prisma dùng errorFormat=minimal để hạn chế in tham số/source khi có lỗi ([tài liệu Prisma v6](https://www.prisma.io/docs/orm/v6/reference/prisma-client-reference#errorformat)). origin/upstreamService phân biệt nguồn lỗi.
5. Giữ response code/message/details/correlation_id. 5xx dùng thông báo an toàn, details=null; mã nghiệp vụ 4xx giữ tương thích. Map lỗi Prisma thường gặp, JSON, upload về status/code phù hợp. Frontend lỗi 5xx hiện mã hỗ trợ.
6. HTTP không tự retry, kể cả POST có Idempotency-Key. Consumer: lỗi contract/JSON/validation/4xx không phục hồi vào DLQ ngay; 408/425/429, lỗi tạm thời và lỗi chưa xác định retry hữu hạn 1/5/15 giây, sau đó DLQ. Confirm forward trước ack; Inbox vẫn bảo vệ tác động trong DB.
7. Outbox tiếp tục retry publish với backoff hiện có (tối đa 60 giây), giữ row chưa published. Lỗi routing/kết nối có thể được sửa bằng topology/hạ tầng; không tự xóa sự kiện. Consumer poison dùng DLQ. Không đánh dấu nghiệp vụ hoàn tất thay cho bước thực tế.
8. Circuit Breaker chỉ cho Gateway proxy GET/HEAD theo dependency, đọc enrichment theo dependency, kiểm tra tài khoản hiện hành và Court đọc availability từ Booking. Ngưỡng 3 lỗi dependency, Open 15 giây, Half-Open chỉ một probe. 4xx nghiệp vụ không làm trip. Không cache quyền hay availability. Không bọc bước ghi Saga/charge/refund bằng retry HTTP; những luồng đó đã có retry/idempotency/outbox theo nghiệp vụ.
9. Booking/lịch là bắt buộc: lỗi hoặc payload không đúng cấu trúc trả 5xx, không đổi thành trống. Court/profile enrichment có thể thiếu: giữ booking, thêm warnings và dataStatus.complete=false. Popularity không đọc được thì bookingCount=null. Report ghi consistency=eventual, trạng thái messaging, lastProjectionUpdate và cảnh báo; không cam kết đã bắt kịp hàng đợi. Excel kèm lưu ý độ mới.
10. Loki đơn instance + filesystem 7 ngày, Alloy đọc Docker logs, Grafana Explore; profile logging tùy chọn, không có business service phụ thuộc nó. Chỉ label project/service, tìm ID qua JSON để tránh cardinality cao. Không cần Elasticsearch, Tempo, service nghiệp vụ hay cloud trả phí. Tham chiếu: [Alloy đọc Docker log](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/), [Loki filesystem](https://grafana.com/docs/loki/latest/configure/examples/configuration-examples/).

## File chính

- backend/shared/lib/{trace-context,logger,errors,http-client,circuit-breaker,runtime-errors,db-messaging,outbox-worker,reliable-broker}.js
- backend/shared/middleware/{correlation,error-handler,auth}.js; shared/http/create-service-app.js; shared/events/{envelope,contracts}.js
- Entrypoint bin/www của các service: startup/fatal JSON, lỗi fatal kết thúc process để Docker restart. Compose dùng node trực tiếp.
- user-service: schema + migration 0004_saga_correlation; user-sagas.js; saga-runner.js.
- api-gateway: gateway-service.js, composition-service.js; Court service: availability/popularity; Report: freshness/controller/contract.
- Các app/background job ghi Error thay vì chỉ message và tạo context cho mỗi sweep.
- frontend/src/api/client.js; components/DataStatusNotice.jsx; Booking/History/BookingManagement/Dashboard/Reports/Home.
- infra/docker-compose.yml; docker-compose.logging.yml; docker-compose.tracing-test.yml; infra/logging/*.
- Kiểm thử: shared/http/tracing-errors.test.js; composition-service.test.js; user-saga.test.js; scripts/tracing-{api,broker}.test.js; frontend/tests/tracing-errors.spec.ts.
- start-tracing-stack.js và npm scripts hỗ trợ khởi động/test độc lập. Danh sách đầy đủ xem git diff --name-only và git ls-files --others --exclude-standard.

## Cách chạy môi trường kiểm thử

Từ thư mục gốc D:/7rd_semester/KTHDV/SmashZone-Badminton-Platform:

```powershell
docker build -f infra/Dockerfile -t smashzone-backend:tracing .
docker build -f infra/Dockerfile.frontend -t smashzone-frontend:tracing .
npm run test:tracing:up
npm run test:tracing:api
```

Script chỉ dùng project smashzone-resilience, tạo file khóa test artifacts/resilience.env nếu chưa có; không ghi đè file đang có. Không down -v, reset hoặc seed đè DB hiện hữu.

- Bản mới để kiểm tra: frontend http://127.0.0.1:5194; Gateway :3190; Grafana :3390; Loki :3191.
- Project smashzone đang dùng: :5174/:3100, DB :55433. Không dùng stack này để thử ngắt service.
- DB integration: :55432 và *_integration_db. DB stack API/Playwright: :55434, volume project riêng.
- RabbitMQ test unit/integration :5673; RabbitMQ stack API/UI :5675. Broker test tạo và xóa vhost riêng.
- Giữ đủ dung lượng trống cho Docker images/build cache trước khi build.

Các lệnh kiểm tra:

```powershell
npm run test:unit
docker compose -f infra/docker-compose.test.yml up -d --wait
npm run test:integration
npm run test:tracing:broker
node --env-file=.env --test backend/scripts/broker-recovery.test.js
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5194'
$env:GATEWAY_URL='http://127.0.0.1:3190'
$env:PLAYWRIGHT_BROWSERS_PATH='D:/7rd_semester/KTHDV/SmashZone-Badminton-Platform/artifacts/test-browsers'
npm run test:ui
```

.env cho host integration phải trỏ DB local test :55432; runner/broker test có guard từ chối DB/port khác. Không dùng env production.

## Truy vết một request

Gửi header x-request-id, ví dụ demo-trace-001. Nếu không gửi, lấy x-request-id trên response/Network tab; lỗi API cũng có correlation_id.

Mở Grafana → Explore → SmashZone Logs → chọn khoảng thời gian, Code:

```logql
{project="smashzone-resilience"} | json | correlationId="demo-trace-001" | __error__=""
{project="smashzone-resilience",service="payment-service"} | json | errorCode="INTERNAL_ERROR" | __error__=""
{project="smashzone-resilience"} | json | operationId="SAGA_ID" | __error__=""
{project="smashzone-resilience"} | json | eventId="EVENT_ID" | __error__=""
```

Loki cũng có /loki/api/v1/query_range với query/start/end. JSON timestamp là thời điểm ứng dụng ghi; thời gian index Loki lấy từ Docker log.

Grafana/Loki chỉ bind loopback; Grafana demo cho anonymous Editor để dùng Explore, datasource cấu hình sẵn. Đây là cấu hình local, không đưa nguyên cấu hình anonymous ra Internet. Alloy chỉ thu container có đúng Compose project. Docker socket mount read-only vẫn là quyền truy cập Docker daemon; giới hạn cho collector local tin cậy.

DLQ: tìm log Event handling failed (destination kết thúc .dlq), sửa nguyên nhân rồi chủ động replay:

```powershell
node --env-file=.env backend/scripts/replay-dlq.js booking-service.payment_completed 10
```

Đảm bảo AMQP_URL trỏ đúng môi trường dự định thao tác. Replay giữ body/IDs, reset attempt; kiểm tra queue đích và mandatory+confirm trước ack. Không sửa payload rồi giữ nguyên eventId để cố vượt Inbox.

Bật logging cho stack local thông thường (khi chủ động cập nhật Docker):

```powershell
docker compose --env-file .env -f infra/docker-compose.yml -f infra/docker-compose.logging.yml --profile logging up -d --build
```

Grafana :3300, Loki :3101. Không cần bật profile để nghiệp vụ chạy.

## Bằng chứng và giới hạn

Kết quả và lệnh thực tế được ghi ở bảng nghiệm thu bên dưới. Không cộng các lần chạy lại vào số test độc lập.

- artifacts chứa raw test output, response sự cố, log JSON theo flow, screenshot/trace Playwright; không commit artifacts.
- Log là best effort: ứng dụng giới hạn buffer, Docker non-blocking 4MB + rotation 10MB x3 mỗi container. Nếu logging hỏng quá lâu hoặc log bị rotate trước khi Alloy đọc, có thể mất log. Không có bảo đảm exactly-once cho log; sự kiện nghiệp vụ vẫn nằm ở Outbox/Inbox/DB.
- Không khôi phục được correlation cho log lịch sử trước thay đổi. Outbox/Saga cũ có fallback ổn định như mô tả.
- Circuit Breaker ở bộ nhớ từng process, reset khi restart; không cần kho điều phối chung ở quy mô một instance/service.
- Report vẫn eventual consistency; broker connected không chứng minh hết backlog. complete=null trong trạng thái bình thường tránh tuyên bố dữ liệu đầy đủ tuyệt đối.
- DLQ vẫn cần người vận hành phân tích/replay; không tự replay poison vô hạn.
- Không kiểm chứng HA, tải production, SMTP/push hay thanh toán bên thứ ba. Ví dùng số dư demo.
- Lượt đầu bị gián đoạn do ổ C đầy; Docker được khởi động lại, npm cache chuyển sang artifacts/host-npm-cache-before-tracing trên D, chỉ dọn build cache/image mới không sử dụng, không xóa volume. Các lượt gián đoạn không được tính PASS.
- Image Alloy v1.23.0 đã gặp exit 139 trên máy này; thay bằng v1.21.0 và xác minh runtime/ingestion. Chưa kết luận nguyên nhân lỗi image ban đầu.

## Nghiệm thu thực tế

| Nhóm | Kết quả xác nhận | Evidence local |
| --- | --- | --- |
| Unit | 87/87 | artifacts/tracing-unit-final.log |
| PostgreSQL integration | 28/28, bao gồm Saga mất response/restart, đồng thời, hoàn tiền, projection, reminder và Inbox/Outbox | artifacts/tracing-integration-final.log |
| RabbitMQ recovery/replay | 1/1, retry cạn → DLQ, replay và reconnect | artifacts/tracing-broker-recovery.log |
| RabbitMQ + DB, lỗi tạm thời/permanent/JSON/ID | 1/1; retry giữ trace, một notification/inbox; event hủy thiếu ID không đổi payment; queue replay thiếu vẫn giữ DLQ | artifacts/tracing-broker-final.log |
| API tracing/fault | 8/8 theo Node test runner; MQ tắt/bật, partial, fail-closed lịch, DB readonly, circuit và logging down/refund | artifacts/tracing-api-final.log, tracing-api-results.json |
| API hồi quy Saga trên process thật | 6/6; Booking lỗi → 202, khóa token cũ, User process restart → COMPLETED, lịch/tài chính được giữ | artifacts/tracing-resilience-regression-final.log |
| API hồi quy nghiệp vụ | 29/29; tìm lịch, chồng lịch đã CONFIRMED, địa chỉ/map/radius | artifacts/tracing-api-regression-final.log |
| Playwright phần mới | Hai tình huống app outage/report đạt; Grafana thực sự chạy query Correlation ID + service + error code + 5 phút cũng đạt | artifacts/tracing-ui-new.log; tracing-grafana-ui-final.log |
| Playwright hồi quy | 25/25; cộng với 3 bài mới là 28 tình huống UI đã kiểm chứng | artifacts/tracing-ui-regression.log |
| ESLint các file frontend thay đổi | Exit 0 | artifacts/tracing-eslint.log |
| Docker backend/frontend build | Exit 0, build thành công | artifacts/tracing-backend-build-final-source.log; tracing-frontend-build-verified.log |
| git diff --check | Exit 0 | Đã chạy lại trước báo cáo |

Trace thực có thể tra ngay: business-78b68509-3777-4120-bdfc-e36b1a7e3b1d. File artifacts/tracing-flow-logs.json chứa log từ Gateway + 7 service; cả auth.user_created, user.profile_created và court.created không truyền ID thủ công ở repository vẫn giữ ID này.

Response lỗi DB readonly đã kiểm chứng:

```json
{
  "code": "INTERNAL_ERROR",
  "message": "Hệ thống gặp lỗi. Vui lòng thử lại sau.",
  "details": null,
  "correlation_id": "business-78b68509-3777-4120-bdfc-e36b1a7e3b1d"
}
```

Snapshot main: 10 bảng giữ cùng tập ID, cùng volume; 54 ví có tổng 27.550.000 VND và hash số dư từng ví không đổi e4dd06cd7e826ff542f6545a5002f634. Evidence: artifacts/tracing-main-preservation.json. Bản sửa chạy ở stack riêng :5194/:3190; stack thường dùng :5174/:3100 vẫn dùng image cũ.

Các lần chạy đầu không đạt được giữ trong artifacts: collector chưa khởi động nên query timeout; một bài cleanup dùng socket keep-alive hết hạn sau Docker execFileSync; snapshot cũ so sánh cả timestamp mới và có một court fixture test tồn dư. Đã sửa test driver dùng kết nối riêng khi điều khiển Docker; soft-delete đúng court fixture do lượt lỗi tạo; snapshot vẫn kiểm tra mọi trường nghiệp vụ và chỉ loại dataStatus.asOf sau khi xác nhận timestamp hợp lệ. Không bỏ kiểm tra booking, updatedAt, version, số dư hoặc ledger.

Thêm giới hạn: retention/rotation đã cấu hình và kiểm tra config/runtime, chưa chờ đủ 7 ngày hay stress làm đầy buffer. Không bảo đảm nghiệp vụ chạy khi chính Docker daemon/đĩa host hỏng. Log enqueue trong transaction chưa khẳng định commit/publish; đối chiếu Outbox event published và trạng thái nghiệp vụ thực. Correlation là khóa truy vết chính; các HTTP intent độc lập có ID riêng nếu client không gửi chung, có thể liên kết tiếp bằng operation/booking/event ID.

## Danh sách toàn bộ file thay đổi/thêm mới

```text
backend/api-gateway/bin/www
backend/api-gateway/src/services/composition-service.js
backend/api-gateway/src/services/composition-service.test.js
backend/api-gateway/src/services/gateway-service.js
backend/auth-service/bin/www
backend/auth-service/src/app.js
backend/auth-service/src/services/auth-service.js
backend/booking-service/bin/www
backend/booking-service/src/app.js
backend/booking-service/src/jobs/hold-cleanup-job.js
backend/court-service/bin/www
backend/court-service/src/app.js
backend/court-service/src/services/court-service.js
backend/docs/tracing-error-recovery-2026-12-20.md
backend/notification-service/bin/www
backend/notification-service/src/app.js
backend/notification-service/src/services/notification-service.js
backend/payment-service/bin/www
backend/payment-service/src/app.js
backend/payment-service/src/jobs/reconcile-job.js
backend/reminder-service/bin/www
backend/report-service/bin/www
backend/report-service/src/app.js
backend/report-service/src/controllers/report-controller.js
backend/report-service/src/repositories/report-repository.js
backend/report-service/src/services/report-service.js
backend/scripts/confirmed-overlap-api.test.js
backend/scripts/helpers/alternative-fixture.js
backend/scripts/helpers/stable-response.js
backend/scripts/replay-dlq.js
backend/scripts/resilience-api.test.js
backend/scripts/start-tracing-stack.js
backend/scripts/tracing-api.test.js
backend/scripts/tracing-broker.test.js
backend/scripts/user-saga.test.js
backend/shared/events/contracts.js
backend/shared/events/envelope.js
backend/shared/http/create-service-app.js
backend/shared/http/tracing-errors.test.js
backend/shared/lib/circuit-breaker.js
backend/shared/lib/create-prisma-client.js
backend/shared/lib/db-messaging.js
backend/shared/lib/errors.js
backend/shared/lib/http-client.js
backend/shared/lib/logger.js
backend/shared/lib/outbox-worker.js
backend/shared/lib/reliable-broker.js
backend/shared/lib/runtime-errors.js
backend/shared/lib/trace-context.js
backend/shared/middleware/auth.js
backend/shared/middleware/correlation.js
backend/shared/middleware/error-handler.js
backend/user-service/bin/www
backend/user-service/prisma/migrations/0004_saga_correlation/migration.sql
backend/user-service/prisma/schema.prisma
backend/user-service/src/app.js
backend/user-service/src/controllers/user-controller.js
backend/user-service/src/services/saga-runner.js
backend/user-service/src/services/user-sagas.js
frontend/src/api/client.js
frontend/src/components/DataStatusNotice.jsx
frontend/src/pages/admin/BookingManagementPage.jsx
frontend/src/pages/admin/DashboardPage.jsx
frontend/src/pages/admin/ReportsPage.jsx
frontend/src/pages/customer/BookingPage.jsx
frontend/src/pages/customer/HistoryPage.jsx
frontend/src/pages/public/HomePage.jsx
frontend/tests/tracing-errors.spec.ts
infra/docker-compose.logging.yml
infra/docker-compose.tracing-test.yml
infra/docker-compose.yml
infra/logging/config.alloy
infra/logging/datasources.yml
infra/logging/loki.yml
package.json
```

Outbox có thêm kiểm thử lỗi kép: publish thất bại rồi DB ghi retry cũng thất bại; log vẫn giữ eventId/correlationId và worker nhả trạng thái running để tiếp tục phục hồi.

Ảnh bằng chứng: [dữ liệu thiếu](../../artifacts/playwright/tracing-partial.png), [Booking không khả dụng](../../artifacts/playwright/tracing-booking-unavailable.png), [report trễ](../../artifacts/playwright/tracing-report-delayed.png), [Grafana tìm log thật](../../artifacts/playwright/tracing-grafana.png).

Kiểm tra cuối lúc 16:10 UTC: 47 file runtime khớp source; 7 service sẵn sàng và messaging connected; Gateway, frontend, Grafana, Loki và stack cũ đều trả 200. GET /courts cũng trả 200. Evidence: artifacts/tracing-final-verification.json. Lần probe Loki đầu nhận 503 trong thời gian readiness khởi tạo; lần kiểm tra sau đã 200, giữ lại cả kết quả đầu tại tracing-final-verification-warmup.json.
