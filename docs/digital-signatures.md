# Chữ ký số

Hợp đồng hợp tác (G1) và biên bản công nợ (G3) được ký số bằng chứng thư RSA-2048, nhúng thẳng vào file PDF. Nhà cung cấp ký trước, Kaggri ký sau. Tài liệu có hiệu lực từ lúc Kaggri ký.

Nợ phát sinh theo từng đơn không ký số, chỉ xác nhận và ghi nhật ký như trước.

## Ai giữ khóa nào

| Khóa | Nơi giữ | Ai dùng được |
| --- | --- | --- |
| Khóa của nhà cung cấp | Trình duyệt trên máy của họ (IndexedDB), mã hóa bằng PIN | Chỉ người biết PIN. Khóa và PIN không gửi lên máy chủ |
| Khóa của Kaggri | Máy chủ ký riêng, file mã hóa AES-256-GCM | Quản trị viên, sau khi nhập lại mật khẩu |
| Khóa của CA thử nghiệm | Cùng máy chủ ký | Chỉ máy chủ ký, để cấp và thu hồi chứng thư |

Backend nghiệp vụ không giữ khóa bí mật nào. Kaggri là một bên trong hợp đồng nên không được giữ khóa của nhà cung cấp.

## Luồng ký

1. Nhà cung cấp đăng ký một lần: nhập mật khẩu tài khoản, đặt PIN. Trình duyệt tạo cặp khóa, gửi khóa công khai kèm bằng chứng đang giữ khóa bí mật. Chứng thư mang tên người đại diện và tên đơn vị trong hồ sơ đã duyệt.
2. Backend tạo phiên ký dùng một lần (15 phút), thêm ô chữ ký vào PDF và tính dữ liệu cần ký.
3. Trình duyệt tải đúng file sắp ký, tự tính lại hash. Hash không khớp thì không cho ký.
4. Nhà cung cấp nhập PIN, chữ ký được tạo ngay trên máy họ. Kaggri thì quản trị viên nhập mật khẩu và máy chủ ký tạo chữ ký.
5. Backend nhúng chữ ký, xác minh lại toàn bộ file rồi mới lưu và đổi trạng thái.

Người ký sau chỉ ghi nối tiếp vào cuối file, nên chữ ký trước vẫn kiểm tra được.

Đổi máy, quên PIN hoặc xóa dữ liệu trình duyệt: đăng ký lại. Chứng thư cũ bị thu hồi, tài liệu đã ký vẫn có hiệu lực.

## Cấu trúc code

- `src/signing-core`: tạo và kiểm tra chữ ký trong PDF (CMS, `ETSI.CAdES.detached`), chứng thư, danh sách thu hồi. Không phụ thuộc NestJS hay database.
- `src/signing-service`: máy chủ ký, một tiến trình riêng tại `127.0.0.1:3190`. Chỉ có API nội bộ, bảo vệ bằng `SIGNING_SERVICE_TOKEN`, ghi nhật ký mỗi lần dùng khóa vào `audit.jsonl`.
- `src/modules/signing`: phiên ký, lưu file, API `/api/v1/signing/*`.
- Khóa nằm sau giao diện `KeyStore`, nên có thể thay file mã hóa bằng HSM mà không sửa phần còn lại.

## Chạy

**Demo PBL6:** `npm run pbl6:start` tự tạo cấu hình và khởi động máy chủ ký. Hai file cần giữ lại:

- `storage/pbl6/signing/`: khóa đã mã hóa, chứng thư CA, danh sách chứng thư. `npm run pbl6:v2:backup` có sao lưu.
- `.env.signing-pbl6`: khóa chủ để mở thư mục trên. Lệnh backup **không** chép file này; hãy tự cất một bản ở nơi khác. Mất file này thì phải tạo CA mới, và tài liệu ký trước đó không còn xác minh được với CA mới.

**Môi trường khác:** thêm ba biến `SIGNING_SERVICE_URL`, `SIGNING_SERVICE_TOKEN`, `SIGNING_CA_CERTIFICATE` vào `.env` của backend. Tạo `.env.signing` riêng gồm `SIGNING_STORAGE_DIR`, `SIGNING_MASTER_KEY`, `SIGNING_SERVICE_TOKEN` (cùng token), rồi chạy `npm run build` và `npm run start:signing`. Hai chuỗi bí mật dài ít nhất 32 ký tự ngẫu nhiên. Nếu không cấu hình, backend vẫn chạy bình thường, riêng chức năng ký báo lỗi 503.

Trang web phải mở qua HTTPS hoặc `localhost`, vì trình duyệt chỉ cho dùng WebCrypto ở đó.

## Dữ liệu ký bằng ảnh trước đây

- Hợp đồng đã ký bằng ảnh vẫn có hiệu lực, hiện nhãn "Chữ ký ảnh (bản cũ)".
- Hợp đồng và biên bản G3 đang chờ ký được chuyển sang ký số bằng `npm run pbl6:signing:convert` (chỉ liệt kê) rồi thêm `-- --apply` (thực hiện). Chúng quay về bước nhà cung cấp ký.
- API ký ảnh cũ trả lỗi `DIGITAL_SIGNATURE_REQUIRED`. Ứng dụng mobile hiện chưa ký số được, người dùng ký trên web.

## Kiểm tra một file

- **Trên web:** trang "Kiểm tra tài liệu" cho biết ai ký, ký lúc nào, file có bị sửa không và có phải bản mới nhất không.
- **Adobe Acrobat Reader:** tải chứng thư gốc ở trang trên, vào *Menu > Preferences > Signatures > Identities & Trusted Certificates > More > Trusted Certificates > Import*. Chọn chứng thư vừa nhập, bấm *Edit Trust*, bật *Use this certificate as a trusted root*. Mở lại PDF để xem kết quả. Chưa làm bước này thì Adobe báo danh tính người ký "unknown", dù nội dung vẫn nguyên vẹn.

## Giới hạn

- CA do nhóm tự lập, chứng thư không có giá trị pháp lý như của tổ chức được cấp phép. Khi dùng thật, CA phải độc lập với Kaggri.
- Trang web do Kaggri phát hành. Nếu trang bị cài mã độc, kẻ tấn công có thể lấy PIN lúc người dùng nhập. USB ký số hoặc dịch vụ ký từ xa an toàn hơn.
- Khóa của Kaggri nằm trong file mã hóa, chưa dùng HSM.
- Thời điểm ký lấy theo đồng hồ máy chủ Kaggri, chưa có dấu thời gian từ bên thứ ba.
