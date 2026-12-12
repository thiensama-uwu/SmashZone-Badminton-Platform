# Thêm/sửa sân và vị trí — 12/12/2026

## Lỗi và hành vi sau sửa

Lỗi gốc: form sửa sân gửi lại `imageUrl: /courts/default-court.svg`, nhưng schema cũ chỉ chấp nhận HTTP(S), data image hoặc `/api/uploads/`. Backend trả `400 VALIDATION_ERROR` ở trường imageUrl dù admin chỉ đổi địa chỉ. Schema hiện chấp nhận tên file ảnh tĩnh an toàn trong `/courts/`; đường dẫn traversal và file không phải ảnh vẫn bị từ chối.

Thêm sân bắt buộc có địa chỉ không rỗng và đủ latitude/longitude hợp lệ. Khi sửa vị trí, API yêu cầu gửi cả ba trường trong cùng PATCH; sửa riêng thông tin khác vẫn được. Request không hợp lệ trả `400 VALIDATION_ERROR`, kèm `details.fieldErrors`, không ghi một phần dữ liệu.

Trong form admin, nhập địa chỉ rồi bấm **Tìm địa chỉ** và chọn một kết quả, hoặc bấm/kéo điểm trên bản đồ. Chọn kết quả điền địa chỉ và tọa độ cùng nhau. Gõ lại địa chỉ sẽ xóa tọa độ cũ; chọn điểm khác sẽ tra lại địa chỉ. Nút lưu bị khóa khi thiếu dữ liệu hoặc đang tra cứu. Request cũ bị hủy, kết quả tra địa chỉ/định vị cũ không được ghi đè thao tác mới. Lỗi tra cứu hiển thị ngay trong form và có thể chọn lại điểm để thử lại.

Court tiếp tục sở hữu vị trí. Trang chi tiết khách và tìm lịch thay thế đọc dữ liệu đã lưu. Bán kính là khoảng cách Haversine từ **sân đang chọn**, không phải vị trí thiết bị và không phải khoảng cách đi đường. Không gọi geocoding khi tìm lịch. Không có migration DB mới hoặc thay đổi thuật toán tính tiền.

API chỉ kiểm tra tính đầy đủ/hợp lệ và ghi địa chỉ/tọa độ cùng nhau; không chứng thực một cơ sở kinh doanh có tồn tại ngoài đời. Các sân demo vẫn là giả lập. Địa chỉ được tra trên bản đồ cho điểm mà admin chọn.

## Tra địa chỉ

Hai route admin mới: `GET /courts/location/search?query=...` và `GET /courts/location/reverse?latitude=...&longitude=...`. Proxy Court gọi Nominatim, cache 10 phút, giới hạn hàng đợi, tuần tự tối đa một request/giây và timeout 7 giây. Reverse lookup giữ đúng tọa độ được chọn, không thay bằng tâm đối tượng gần đó. Provider đổi được bằng `GEOCODING_BASE_URL`.

Tìm địa chỉ cần thao tác bấm nút/Enter, không gọi mỗi lần gõ. Có attribution OpenStreetMap. Tham khảo [chính sách Nominatim](https://operations.osmfoundation.org/policies/nominatim/). Bộ giới hạn hiện dành cho một Court instance như cấu hình demo; nếu scale Court cần phối hợp giới hạn giữa các instance. Không dùng paid API/key.

## Bằng chứng kiểm thử

| Kiểm tra | Kết quả | Log trong artifacts |
| --- | --- | --- |
| Unit | 44/44 | location-unit-final.log |
| Integration trên PostgreSQL test riêng | 20/20 | location-integration.log |
| API image/location mới | 7/7, gồm test cha và 6 subtest | location-api.log |
| API hồi quy tìm lịch/chống chồng/2 replica | 23/23 | location-api-regression.log |
| Playwright hồi quy cũ | 19/19 | location-playwright-full-final.log |
| Playwright vị trí mới | 4/4, không skip | location-ui-fixed-geometry.log |
| Geocoding thật | Search 200, reverse 200 | location-geocoder-smoke.json |
| Playwright dùng geocoding thật | 1 luồng thêm → sửa điểm → khách xem, không mock | location-live-browser.log, location-live-browser-result.json |
| Frontend lint/build | Đạt | location-lint-final.log, location-build-final.log |

API location đã kiểm tra thiếu địa chỉ/từng tọa độ, địa chỉ trắng, vượt miền tọa độ, đường dẫn ảnh sai; lưu toàn bộ payload có ảnh mặc định; từ chối PATCH vị trí thiếu trường và đối chiếu snapshot không đổi. Sân riêng được dịch từ ngoài 5 km vào khoảng 1,11 km rồi ra ngoài: khách thấy địa chỉ mới, kết quả bán kính thêm/bỏ sân đúng. Số dư, ledger và booking của tài khoản kiểm thử giữ nguyên. Route geocoding từ chối không đăng nhập, sai role và query sai trước khi gọi upstream.

Playwright mới bao phủ form bắt buộc, nhập lại địa chỉ, marker bị xóa, thêm sân qua API thật, sửa sân giữ ảnh tĩnh, click bản đồ, phản hồi reverse chậm bị hủy, khách xem địa chỉ/popup marker mới, tìm trong/ngoài bán kính sau cập nhật, lỗi geocoder có retry và callback định vị lỗi đến muộn. Bốn ca này chỉ stub **biên geocoding** để chủ động tạo dữ liệu/lỗi/race; CRUD, auth, tìm bán kính và ví gọi backend thật. So sánh tọa độ dùng sai số 1e-10 độ để phù hợp số thực PostgreSQL/JSON.

Lượt browser thật bổ sung đã chạy với **0 request mock**: tìm “Đà Nẵng Việt Nam” trả 200, thêm sân bằng form trả 201, chọn điểm mới trên map/reverse trả 200, lưu sửa trả 200. Khách mở trang chi tiết thấy địa chỉ và popup marker mới ở Đường Yên Khê 1. Đã xem hai ảnh [form admin](../../artifacts/playwright/court-location-live-editor.png) và [trang khách](../../artifacts/playwright/court-location-live-public.png). Sân QA của lượt này được xóa mềm sau khi chụp; không phải sân thật ngoài đời.

Các lượt Playwright đầu bị lỗi selector tên trường có dấu `*` và so sánh float bằng tuyệt đối; đã sửa bộ kiểm thử để chọn đúng nhãn và so sánh với sai số trên. Lượt chạy toàn bộ có 21 pass, 1 fail, 1 skip: điểm test bấm cố định theo pixel nằm cách sân gốc 5,635 km nên bị loại đúng khỏi bộ lọc 5 km. Đã đổi fixture sang điểm gần tâm bản đồ, giữ nguyên assertion phải tìm thấy trong bán kính và không thấy sau khi dời ra xa. 19 ca hồi quy cũ đều đạt trong lượt này; bốn ca vị trí được chạy lại riêng. Log ban đầu giữ ở `location-ui-focused.log`, `location-ui-focused-final.log` và `location-playwright-full-final.log`; không lấy lượt lỗi làm PASS.

Integration dùng PostgreSQL test cổng 55432 và các DB `*_integration_db`, đã dừng sau kiểm tra. HTTP/UI chạy trên **stack demo riêng 3100/5174**, có ghi dữ liệu demo thật bằng API. Fixture location dùng tên/ID riêng và kiểm tra quyền sở hữu trước khi xóa mềm sân; không sửa bốn sân Demo A–D. API booking fixture hủy/hoàn booking riêng. Bộ hồi quy admin cũ thực hiện thanh toán 225.000đ/lượt bằng ví admin demo (nạp 500.000đ nếu thiếu), check-in và hoàn thành booking QA; đã chạy ca này hai lượt ở giai đoạn kiểm chứng này. Booking COMPLETED và tác động ví demo của ca này được giữ lại. Tài khoản QA và lịch sử kiểm thử có thể còn trong demo. Không reset volume hoặc sửa lịch đặt của khách đang test.

## Build và chạy lại

Do ổ C thiếu chỗ, lượt này dùng build tăng dần từ image Linux đang có, sau khi đối chiếu package-lock không đổi: COPY đúng ba file production Court đã sửa, tài liệu OpenAPI và frontend dist mới. Không dùng docker commit hoặc đưa env runtime vào image. Dockerfile chuẩn trong infra vẫn phục vụ clean build. Hash SHA-256 ba file Court chạy trong container khớp mã nguồn, có bằng chứng tại `location-runtime-hashes.json`; index frontend đang chạy khớp SHA-256 của dist mới.

Dependency máy hiện tại được đặt trong `D:\7rd_semester\KTHDV\SmashZone-Badminton-Platform\artifacts\location-task-deps`, liên kết từ node_modules trong worktree. Bước chuyển ban đầu đã đi theo junction của workspace; đã khôi phục các thư mục source và đối chiếu hash với bản sao trước khi tiếp tục. Giữ bản sao trong `source-backups` ở cùng thư mục, không dùng reset/checkout ghi đè thay đổi. Không xóa thư mục dependency này khi đang dùng cấu hình máy hiện tại. Ổ C vẫn còn dưới 1 GB; không dọn dữ liệu cá nhân hoặc volume Docker.

```powershell
npm run test:unit
docker compose -f infra/docker-compose.test.yml up -d postgres --wait
npm run test:integration
docker compose -f infra/docker-compose.test.yml stop postgres
node --test backend/scripts/court-location-api.test.js
node --test --test-concurrency=1 backend/scripts/alternative-search-api.test.js backend/scripts/confirmed-overlap-api.test.js backend/scripts/replicas-api.test.js
$env:PLAYWRIGHT_BASE_URL='http://127.0.0.1:5174'
$env:GATEWAY_URL='http://127.0.0.1:3100'
npm run test:ui
```

Tile bản đồ và tra địa chỉ cần mạng; tìm lịch theo bán kính dùng tọa độ trong DB nên vẫn độc lập với hai dịch vụ ngoài này. Không push/merge hoặc triển khai ra môi trường bên ngoài.

Kiểm tra cuối lúc 10:16 ngày 12/12/2026: 13 container demo đang chạy; 12 container có healthcheck đều healthy, frontend không cấu hình Docker healthcheck và được xác nhận HTTP 200. Gateway ready, ảnh tĩnh và OpenAPI mới đều truy cập được. Không còn sân fixture Location đang hoạt động. Có snapshot `location-final-health.json`; `git diff --check` trả exit 0. Không có lượt chạy lại toàn bộ 23 ca sau sửa fixture: bằng chứng cuối gồm 19 ca hồi quy đã đạt và lượt chạy riêng 4/4 ca vị trí đã đạt, cộng lượt browser geocoding thật.
