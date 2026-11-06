# Đặc tả nghiệp vụ giấy tờ tiếp nhận nhà cung cấp

Ngày lập: 06/11/2026.

**Trạng thái:** hướng nghiệp vụ đã thống nhất với chủ dự án; tài liệu làm cơ sở triển khai tiếp. Các thay đổi về một file đáp ứng nhiều yêu cầu và Admin kiểm tra từng yêu cầu **chưa được triển khai trong backend hiện tại**.

**Phạm vi:** giấy tờ và bằng chứng trong Module 2 — Vendor Onboarding. Tài liệu này không thay đổi quy trình ký thỏa thuận và không xác lập một bộ yêu cầu pháp lý áp dụng chung cho mọi tổ chức/cá nhân.

## 1. Mục đích

Kaggri thu thập thông tin và tài liệu để Admin quyết định có tiếp nhận một Vendor vào nền tảng hay không. Cần trả lời được:

1. Ai là người đăng ký/đại diện?
2. Cơ sở đăng ký hoạt động dưới loại hình nào?
3. Thông tin kinh doanh và thuế được khai có bằng chứng hỗ trợ phù hợp không?
4. Với cá nhân sản xuất, có cơ sở để ghi nhận hoạt động sản xuất được khai hay không?
5. Hồ sơ còn thiếu gì, Admin đã kiểm tra phần nào và vì sao yêu cầu bổ sung?

Upload thành công chỉ xác nhận hệ thống nhận được file hợp lệ về kỹ thuật. Không mặc nhiên xác nhận nội dung file là thật, người đăng ký có thẩm quyền đại diện hoặc mọi thông tin đã được đối chiếu với nguồn độc lập.

## 2. Phân biệt các khái niệm

| Khái niệm | Ý nghĩa | Ví dụ |
|---|---|---|
| Thông tin khai báo | Trường dữ liệu Vendor nhập | Tên pháp lý, mã số thuế, người đại diện |
| Tài liệu/file | Một tệp được upload và lưu riêng tư | Một bản PDF gồm nhiều trang |
| Yêu cầu hồ sơ | Nội dung cần có bằng chứng để kiểm tra | Thông tin đăng ký kinh doanh, thông tin thuế |
| Liên kết bằng chứng | File nào được dùng để hỗ trợ yêu cầu nào | File A hỗ trợ yêu cầu kinh doanh và yêu cầu thuế |
| Quyết định kiểm tra | Kết luận của Admin đối với bằng chứng cho một yêu cầu | Chấp nhận thông tin kinh doanh; yêu cầu bổ sung phần thuế |
| Quyết định hồ sơ | Kết quả xét duyệt toàn bộ đơn onboarding | APPROVED / NEEDS_INFORMATION / REJECTED |

**Một file có thể hỗ trợ nhiều yêu cầu. Một yêu cầu cũng có thể cần nhiều file.** Không đồng nhất số file phải upload với số yêu cầu phải đáp ứng.

## 3. Ma trận yêu cầu theo loại hình Vendor

Đây là chính sách tiếp nhận nội bộ được đề xuất giữ ở mức MVP. Không yêu cầu riêng một tờ giấy nếu một tài liệu khác đã thể hiện đầy đủ nội dung cần kiểm tra.

| Loại hình | Định danh người đại diện | Thông tin đăng ký kinh doanh | Thông tin thuế | Bằng chứng hoạt động sản xuất |
|---|---|---|---|---|
| Cá nhân sản xuất — INDIVIDUAL_PRODUCER | Bắt buộc | Không bắt buộc trong chính sách MVP này | Không bắt buộc trong chính sách MVP này | Bắt buộc |
| Hộ kinh doanh — HOUSEHOLD_BUSINESS | Bắt buộc | Bắt buộc | Bắt buộc | Không bắt buộc mặc định |
| Hợp tác xã — COOPERATIVE | Bắt buộc | Bắt buộc | Bắt buộc | Không bắt buộc mặc định |
| Doanh nghiệp — ENTERPRISE | Bắt buộc | Bắt buộc | Bắt buộc | Không bắt buộc mặc định |

“Không bắt buộc trong MVP” chỉ mô tả điều kiện tiếp nhận của phần mềm, không phải kết luận về nghĩa vụ đăng ký kinh doanh/thuế của từng trường hợp thực tế.

Nếu một yêu cầu không áp dụng theo ma trận, không tạo nó như một yêu cầu bắt buộc đang MISSING. Không cần thêm quy trình miễn trừ tùy ý cho Admin trong MVP; thay đổi chính sách phải được cấu hình rõ và ghi nhận phiên bản.

## 4. Nội dung và tiêu chí kiểm tra từng yêu cầu

### 4.1. Định danh người đại diện

- Mục đích: đối chiếu người đứng ra đăng ký với thông tin người đại diện được khai.
- Ví dụ bằng chứng: bản chụp giấy tờ định danh phù hợp, như CCCD hoặc hộ chiếu. Đây là ví dụ để thiết kế tiếp nhận, không phải danh sách giấy tờ có giá trị pháp lý đã được hệ thống xác minh.
- Admin kiểm tra: file đọc được; các mặt/trang cần đối chiếu đã đủ; thông tin người đại diện có nhất quán; ngày hết hạn, nếu áp dụng, chưa hết hiệu lực tại thời điểm quyết định.
- Không chấp nhận: ảnh không đọc được, thiếu phần cần đối chiếu, thông tin mâu thuẫn chưa được giải thích hoặc tài liệu đã hết hạn.
- Giấy tờ định danh không tự chứng minh quyền đại diện cho một tổ chức. Nếu người đăng ký khác người được thể hiện có thẩm quyền trong hồ sơ tổ chức, Admin cần yêu cầu tài liệu giải thích/ủy quyền phù hợp trước khi duyệt; không tự suy ra thẩm quyền chỉ từ tên tài khoản.

### 4.2. Thông tin đăng ký kinh doanh

- Mục đích: đối chiếu tên cơ sở, loại hình và số đăng ký được khai.
- Ví dụ bằng chứng: tài liệu đăng ký phù hợp với hộ kinh doanh, HTX hoặc doanh nghiệp.
- Admin kiểm tra: tên pháp lý, loại hình, số đăng ký và thông tin đại diện/địa chỉ liên quan có nhất quán với hồ sơ; file có đủ phần cần đối chiếu.
- Khác biệt chưa giải thích phải được yêu cầu bổ sung. Không chấp nhận chỉ dựa vào việc tên file có chữ “đăng ký”.

### 4.3. Thông tin thuế

- Mục đích: có bằng chứng hỗ trợ mã số thuế và đối tượng được khai trong hồ sơ.
- Có thể dùng tài liệu đăng ký đã thể hiện thông tin thuế, tài liệu về đăng ký thuế hoặc tài liệu khác đủ nội dung để Admin đối chiếu.
- **Không bắt buộc upload một file “giấy đăng ký thuế” riêng.**
- Admin kiểm tra: mã số thuế đọc được, gắn đúng đối tượng và nhất quán với trường taxCode. Nếu tài liệu không thể hiện đủ phần này, yêu cầu bổ sung riêng cho yêu cầu thuế.
- registrationNumber và taxCode vẫn là hai trường dữ liệu riêng. Chỉ điền trùng nếu thông tin thực tế hỗ trợ; không sao chép cùng một placeholder để vượt validation.

### 4.4. Bằng chứng hoạt động sản xuất

- Mục đích: có cơ sở để Admin đánh giá hoạt động sản xuất mà cá nhân khai báo.
- Có thể gồm nhiều file: tài liệu về cơ sở/vùng sản xuất, thông tin về hoạt động sản xuất hoặc ảnh cơ sở kèm mô tả nguồn, địa điểm và mối liên hệ với người đăng ký.
- Admin kiểm tra: bằng chứng liên quan trực tiếp tới hoạt động được khai; xác định được mối liên hệ với Vendor; nội dung có đủ để giải thích địa điểm và loại hoạt động không.
- **Một ảnh nông trại bất kỳ không mặc nhiên đủ điều kiện.** Ảnh minh họa lấy trên Internet không tự chứng minh Vendor sở hữu, quản lý hoặc có hoạt động ở cơ sở đó.
- MVP không đặt số ảnh cứng để thay thế tiêu chí nội dung. Admin phải ghi rõ cần bổ sung gì nếu bằng chứng chưa đủ, thay vì chỉ yêu cầu “thêm ảnh”.

### 4.5. Chứng nhận sản phẩm và tài liệu khác

- PRODUCT_CERTIFICATION là tài liệu tùy chọn trong onboarding MVP, không tự tạo badge VietGAP/Organic hoặc kết luận sản phẩm đã được chứng nhận.
- OTHER là nhóm tài liệu bổ sung, ví dụ giải thích thay đổi thông tin hoặc mối liên hệ của người đại diện.
- Nhóm file OTHER không tự đáp ứng mọi yêu cầu. Nó chỉ được tính khi Admin chấp nhận liên kết bằng chứng tương ứng.
- Việc chấp nhận giấy tờ onboarding không đồng nghĩa mọi sản phẩm của Vendor được duyệt hay chứng nhận được xác minh.

## 5. Một file đáp ứng nhiều yêu cầu

### 5.1. Ví dụ

Vendor upload `dang-ky-co-so.pdf`, khai rằng file hỗ trợ hai yêu cầu:

| File | Yêu cầu | Kết quả có thể có |
|---|---|---|
| dang-ky-co-so.pdf | Thông tin đăng ký kinh doanh | ACCEPTED |
| dang-ky-co-so.pdf | Thông tin thuế | NEEDS_REPLACEMENT vì không đọc được mã số thuế |

Kết quả của phần thuế không làm mất quyết định chấp nhận phần đăng ký kinh doanh nếu phần đó vẫn có đủ căn cứ. Vendor có thể bổ sung một file khác cho thuế mà không upload lại file cũ.

### 5.2. Quyền của Vendor và Admin

- Vendor được đề xuất các yêu cầu mà file hỗ trợ; một file có thể chọn nhiều yêu cầu.
- Việc Vendor tự chọn chỉ tạo liên kết chờ kiểm tra, không làm yêu cầu thành ACCEPTED.
- Admin được xác nhận file hỗ trợ những yêu cầu nào và yêu cầu bổ sung đối với phần chưa đạt. Việc bổ sung/sửa liên kết phải có lịch sử.
- Không để một file của Vendor A hoặc của một hồ sơ khác được gắn vào hồ sơ hiện tại bằng cách gửi documentId tùy ý.
- Upload cùng file hai lần không tạo thêm giá trị kiểm chứng. SHA-256 có thể hỗ trợ phát hiện trùng trong cùng hồ sơ, nhưng không chứng minh tính thật giả và không được làm lộ việc Vendor khác đã có file đó.

## 6. Trạng thái yêu cầu hồ sơ

| Trạng thái | Nghĩa | Vendor cần làm gì? |
|---|---|---|
| MISSING | Chưa có bằng chứng đang áp dụng | Upload/gắn bằng chứng phù hợp |
| PENDING_REVIEW | Có bằng chứng mới hoặc thay đổi cần Admin xem | Chờ kiểm tra sau khi submit |
| ACCEPTED | Admin đã chấp nhận bộ bằng chứng hiện hành cho yêu cầu | Chưa cần bổ sung nếu bằng chứng/thông tin không thay đổi |
| NEEDS_REPLACEMENT | Bằng chứng đã được xem nhưng chưa đủ/không còn phù hợp | Sửa hoặc bổ sung đúng lý do được nêu |

Trạng thái tính trên yêu cầu và phiên bản bằng chứng, không chỉ trên file. Các quy tắc tổng hợp:

1. ACCEPTED chỉ khi có quyết định chấp nhận hiện hành bao phủ bộ bằng chứng đủ cho yêu cầu; các file cần thiết vẫn còn hợp lệ và gắn đúng phiên bản thông tin khai báo.
2. Nếu bằng chứng thiết yếu hoặc thông tin liên quan thay đổi, quyết định chấp nhận cũ không còn là quyết định cho phiên bản mới; chuyển về PENDING_REVIEW khi có bằng chứng mới chờ xem.
3. Nếu bộ bằng chứng đang áp dụng không đạt/đã hết hạn và chưa có phần thay thế chờ xem, trạng thái là NEEDS_REPLACEMENT.
4. Nếu chưa từng có bằng chứng hỗ trợ, trạng thái là MISSING.
5. File bổ sung không thiết yếu chưa được dùng để thay thế bộ bằng chứng đã chấp nhận không tự làm mất ACCEPTED. Nếu Vendor chủ động thay thế bộ bằng chứng, phải tạo phiên bản kiểm tra mới.

MVP dùng trạng thái yêu cầu làm thông tin quyết định, còn quyết định và lịch sử được lưu để giải thích trạng thái đó. Không cho frontend trực tiếp PATCH yêu cầu thành ACCEPTED.

## 7. Luồng Vendor và Admin

### Bước 1 — Tạo hồ sơ nháp

Vendor chọn loại hình, điền thông tin và thấy các yêu cầu bắt buộc tương ứng. Giao diện tách “thông tin còn thiếu” với “bằng chứng còn thiếu”.

### Bước 2 — Upload và đề xuất liên kết

Vendor upload file một lần, chọn một hoặc nhiều yêu cầu. Có thể bổ sung nhiều file cho một yêu cầu. File mới ở trạng thái chờ kiểm tra; hệ thống không tự duyệt nội dung.

### Bước 3 — Submit

Chỉ cho gửi nếu thông tin bắt buộc hợp lệ và mọi yêu cầu bắt buộc có ít nhất bằng chứng đang áp dụng để kiểm tra. Không dùng chính file đã bị từ chối/hết hạn làm bằng chứng duy nhất cho lần gửi lại.

**Không yêu cầu tất cả đã ACCEPTED trước lần submit đầu tiên**, vì Admin chưa có cơ hội kiểm tra. Điều kiện submit khác điều kiện phê duyệt.

### Bước 4 — Admin kiểm tra

Admin xem hồ sơ, mở file được phân quyền, đối chiếu thông tin rồi ghi quyết định theo từng yêu cầu và bộ bằng chứng. Không chỉ đánh dấu một trạng thái chung cho mọi file.

| Quyết định kiểm tra | Điều kiện ghi nhận |
|---|---|
| Chấp nhận | Chỉ rõ yêu cầu, file/phiên bản bằng chứng đã xem và phạm vi chấp nhận |
| Yêu cầu bổ sung/thay thế | Bắt buộc có lý do cụ thể và hướng dẫn phần cần bổ sung |

Ví dụ lý do tốt: “Trang chứa mã số thuế bị mờ; vui lòng cung cấp trang rõ nét có mã số và tên cơ sở.” Lý do “Không hợp lệ” đơn thuần chưa đủ để Vendor biết cách khắc phục.

### Bước 5 — Quyết định toàn hồ sơ

- APPROVE chỉ được phép khi mọi yêu cầu bắt buộc đều ACCEPTED cho phiên bản hiện tại, các trường khai báo hợp lệ và không có thay đổi chưa được kiểm tra ảnh hưởng đến kết luận.
- NEEDS_INFORMATION khi còn phần cần sửa/bổ sung. Response phải chỉ rõ từng yêu cầu cùng lý do, thay vì chỉ trả một thông báo chung.
- REJECT khi Admin quyết định không tiếp nhận hồ sơ. Phải lưu lý do; không dùng REJECT thay cho một lỗi có thể khắc phục bằng upload lại ảnh rõ nét.
- Việc tài khoản đang SUSPENDED không được bị thao tác duyệt hồ sơ tự động chuyển về ACTIVE.

### Bước 6 — Vendor bổ sung và gửi lại

Chỉ các yêu cầu bị ảnh hưởng cần kiểm tra lại. Những phần đã chấp nhận và không thay đổi được giữ kết quả. Trước khi duyệt toàn hồ sơ vẫn phải kiểm tra lại tính còn hiệu lực của bằng chứng và phiên bản đang áp dụng.

### Bước 7 — Ký thỏa thuận và điều kiện bán

Giữ quy trình Module 2: hồ sơ được duyệt → tạo thỏa thuận → nền tảng ký → Vendor ký. Chỉ bán khi đáp ứng đầy đủ VendorEligibilityService, bao gồm tài khoản hoạt động và thỏa thuận có hiệu lực. ACCEPTED của giấy tờ không tự cấp quyền bán.

## 8. Chỉnh sửa, thay thế và bảo toàn lịch sử

| Thay đổi | Xử lý nghiệp vụ |
|---|---|
| Đổi file hoặc bộ bằng chứng đã được chấp nhận | Tạo phiên bản bằng chứng mới; kiểm tra lại yêu cầu liên quan |
| Đổi người đại diện | Kiểm tra lại yêu cầu định danh và các yêu cầu có liên quan tới thẩm quyền đại diện |
| Đổi mã số thuế | Kiểm tra lại yêu cầu thông tin thuế |
| Đổi tên pháp lý/số đăng ký/loại hình | Xác định lại yêu cầu bắt buộc và kiểm tra lại các phần liên quan |
| Đổi mô tả giới thiệu không ảnh hưởng bằng chứng | Không mặc định yêu cầu upload lại toàn bộ giấy tờ |
| Tài liệu có expiresAt đã hết hạn | Không coi là bằng chứng hợp lệ để duyệt mới; hiển thị lý do cần cập nhật |

Không thay nội dung file tại cùng một storage key. File mới có ID, storage key và hash mới. Không xóa cứng file hoặc quyết định đã được dùng để duyệt; lưu quan hệ thay thế và người/thời điểm thực hiện.

Trong MVP, hồ sơ APPROVED được giữ như snapshot đã duyệt. Chỉnh sửa thông tin trọng yếu sau duyệt cần luồng hồ sơ/phiên bản xét lại, không mở lại quyền sửa trực tiếp snapshot cũ. Không âm thầm sửa nội dung thỏa thuận đã ký.

Đối với Vendor đã hoạt động mà bằng chứng sau này hết hạn: cần hiển thị cảnh báo/yêu cầu cập nhật và chuyển cho Admin xử lý theo chính sách vận hành. Tài liệu này **không chốt tự động đình chỉ tài khoản hoặc hủy thỏa thuận chỉ vì một mốc hết hạn**; nếu triển khai tác vụ tự động, phải có chính sách riêng về thông báo, thời hạn bổ sung và quyền bán.

## 9. Dữ liệu cần lưu cho mỗi lần kiểm tra

- Application ID và phiên bản hồ sơ/thông tin được kiểm tra.
- Yêu cầu hồ sơ, tính bắt buộc và phiên bản chính sách áp dụng.
- File ID/phiên bản/hash của bằng chứng được xem; có thể nhiều file.
- Quyết định, trạng thái trước/sau, lý do và hướng dẫn bổ sung.
- Admin thực hiện, thời điểm và requestId để truy vết.
- Quan hệ với quyết định cũ nếu quyết định được thay thế hoặc thu hồi.

Quyết định kiểm tra cũ không bị ghi đè. Nếu Admin sửa kết luận, tạo sự kiện/phiên bản quyết định mới kèm lý do.

## 10. Bảo mật và xử lý file

- Vendor chỉ xem/upload tài liệu thuộc hồ sơ của mình, trong trạng thái cho phép chỉnh sửa.
- Admin được cấp quyền mới được xem file và ghi quyết định. Buyer/public không được xem tài liệu, số định danh, nội dung pháp lý hoặc liên kết storage.
- Chỉ phục vụ file qua endpoint có kiểm tra quyền. Không dùng public URL như ảnh catalog và không trả đường dẫn filesystem/storage key.
- Giữ giới hạn hiện có: PDF, PNG, JPEG; mặc định 10 MB/file qua MAX_DOCUMENT_UPLOAD_MB. Kiểm tra nội dung thực, không chỉ MIME hoặc đuôi file; dùng tên lưu ngẫu nhiên và chặn path traversal.
- Không ghi nội dung giấy tờ, token hoặc dữ liệu định danh nhạy cảm vào log chung. Thông báo lỗi không làm lộ hồ sơ của Vendor khác.
- Quyền xóa và thời gian lưu giấy tờ cần được quy định riêng trước khi vận hành thật. Trong MVP, không cho xóa cứng bằng chứng đã tham gia quyết định duyệt.

## 11. Cách diễn đạt trên giao diện

Nên hiển thị theo **yêu cầu hồ sơ**, dưới mỗi yêu cầu là các file hỗ trợ và kết quả kiểm tra.

Ví dụ cho một hộ kinh doanh:

| Yêu cầu | File hỗ trợ | Trạng thái | Ghi chú |
|---|---|---|---|
| Định danh người đại diện | dinh-danh.pdf | ACCEPTED | Đã đối chiếu thông tin trong hồ sơ |
| Thông tin đăng ký kinh doanh | dang-ky.pdf | ACCEPTED | Đã kiểm tra phần thông tin đăng ký |
| Thông tin thuế | dang-ky.pdf | NEEDS_REPLACEMENT | Mã số thuế bị mờ; cần bổ sung phần rõ nét |

Nhãn nên dùng: “Đã được Admin Kaggri kiểm tra hồ sơ” hoặc “Bằng chứng được chấp nhận cho yêu cầu này”. Không tự dùng “Đã xác thực pháp lý”, “Được cơ quan nhà nước xác nhận” hoặc “Chứng nhận sản phẩm chính thức”.

Vendor không cần xem hash, storage key hoặc ID của Admin. Thông tin hiển thị hữu ích là yêu cầu, tên file, ngày upload, kết quả, lý do và hành động cần làm.

## 12. Định hướng dữ liệu và API để triển khai

Phần này là đề xuất kỹ thuật, chưa phải API đang có.

| Thành phần | Vai trò |
|---|---|
| VendorDocument hiện có | Metadata và nội dung file riêng tư; mỗi upload là một bản bất biến |
| ApplicationRequirement | Yêu cầu của một hồ sơ, bắt buộc hay không và phiên bản chính sách |
| RequirementEvidence | Quan hệ nhiều-nhiều giữa yêu cầu và file, có thông tin phiên bản/đang áp dụng |
| RequirementReview | Quyết định theo yêu cầu và bộ bằng chứng được xem, người duyệt, lý do, thời điểm |

Không cần làm workflow engine tổng quát. Tên model/API cuối cùng có thể điều chỉnh khi triển khai, nhưng phải giữ các quy tắc nghiệp vụ trong tài liệu.

### 12.1. Tương thích với mã loại tài liệu cũ

| Mã hiện có | Yêu cầu được diễn giải trong thiết kế mới |
|---|---|
| REPRESENTATIVE_ID | Định danh người đại diện |
| BUSINESS_REGISTRATION | Thông tin đăng ký kinh doanh |
| TAX_REGISTRATION | Thông tin thuế, không yêu cầu một file riêng có đúng tên này |
| FARM_OR_PRODUCER_EVIDENCE | Bằng chứng hoạt động sản xuất |
| PRODUCT_CERTIFICATION, OTHER | Phân loại tài liệu tùy chọn, không tự động thỏa mãn yêu cầu bắt buộc |

Không dùng một trường documentType đơn lẻ để quyết định toàn bộ các yêu cầu mà file có thể đáp ứng. Có thể giữ trường cũ làm nhãn phân loại/tương thích trong giai đoạn chuyển đổi.

### 12.2. API cần bổ sung hoặc mở rộng

- Upload: hỗ trợ danh sách requirementIds mà Vendor đề xuất; kiểm tra cùng hồ sơ và đúng quyền.
- Tiến độ onboarding: trả danh sách requirements, trạng thái, bằng chứng liên quan và lý do còn thiếu. Tách missingFields khỏi missingRequirements và pendingRequirements.
- Admin: endpoint ghi quyết định cho một yêu cầu và bộ evidence IDs, kèm expectedVersion để chặn quyết định trên dữ liệu đã thay đổi.
- Lịch sử: trả quyết định đã lược bỏ thông tin nội bộ không cần thiết đối với Vendor.
- Approve toàn hồ sơ: kiểm tra lại mọi yêu cầu bắt buộc trong transaction; không tin trạng thái do frontend gửi.

Khi hai Admin xử lý đồng thời hoặc Vendor thay bằng chứng trong lúc duyệt, thao tác dùng phiên bản cũ phải bị conflict; không được duyệt nhầm một file/thông tin mà Admin chưa xem.

## 13. Tiêu chí nghiệm thu

| STT | Kịch bản | Kết quả cần đạt |
|---|---|---|
| 1 | Cá nhân sản xuất mở onboarding | Thấy đúng yêu cầu định danh và hoạt động sản xuất |
| 2 | Hộ kinh doanh/HTX/doanh nghiệp mở onboarding | Thấy yêu cầu định danh, kinh doanh và thuế |
| 3 | Một PDF hỗ trợ cả kinh doanh và thuế | Upload một lần, có hai liên kết bằng chứng |
| 4 | Vendor tự khai file đáp ứng hai yêu cầu | Cả hai chưa tự thành ACCEPTED |
| 5 | Admin chấp nhận phần kinh doanh, chưa chấp nhận thuế | Hai yêu cầu có trạng thái độc lập |
| 6 | Vendor bổ sung file thuế | Không bắt upload lại bằng chứng kinh doanh còn phù hợp |
| 7 | Yêu cầu bổ sung không có lý do | Bị từ chối bởi validation |
| 8 | Submit thiếu trường hoặc chưa có bằng chứng cho yêu cầu bắt buộc | Bị chặn, trả chi tiết phần thiếu |
| 9 | Submit lần đầu có đủ dữ liệu/bằng chứng nhưng chưa được Admin xem | Được chuyển sang PENDING_REVIEW |
| 10 | Admin approve khi còn yêu cầu chưa ACCEPTED | Bị chặn |
| 11 | Đủ yêu cầu ACCEPTED ở đúng phiên bản hiện tại | Cho duyệt hồ sơ và tiếp tục quy trình thỏa thuận |
| 12 | File hoặc trường trọng yếu thay đổi | Phần liên quan cần kiểm tra lại; giữ lịch sử cũ |
| 13 | Bằng chứng hết hạn trước khi Admin duyệt | Không cho dùng làm căn cứ chấp nhận hiện hành |
| 14 | Hai Admin duyệt cùng phiên bản hoặc phiên bản đã thay đổi | Không tạo kết quả mâu thuẫn; request cũ bị conflict |
| 15 | Vendor gửi documentId thuộc người khác | Bị từ chối, không lộ nội dung |
| 16 | Buyer/public truy cập tài liệu | Bị từ chối |
| 17 | Thay thế file đã được dùng để duyệt | Không xóa bằng chứng/quyết định lịch sử |
| 18 | Hồ sơ được duyệt nhưng chưa ký hoặc tài khoản bị đình chỉ | Chưa đủ điều kiện bán |
| 19 | Có tài liệu chứng nhận sản phẩm | Không tự tạo badge xác minh |
| 20 | Chạy dữ liệu demo | Được nhận diện là fixture; không tuyên bố xác minh pháp lý thật |

## 14. So sánh với backend hiện tại

| Nội dung | Hiện tại | Theo tài liệu này |
|---|---|---|
| Phân loại giấy tờ theo loại Vendor | Có | Giữ, diễn giải thành yêu cầu cần chứng minh |
| Một file đáp ứng nhiều yêu cầu | Chưa có mô hình liên kết | Có liên kết nhiều-nhiều |
| Kiểm tra file PDF/PNG/JPEG, giới hạn upload | Có | Giữ |
| Kiểm tra giấy tờ cần có khi submit | Chủ yếu theo documentType và trạng thái file | Theo yêu cầu và bộ bằng chứng hiện hành |
| Quyết định chi tiết theo từng yêu cầu | Chưa có luồng hoàn chỉnh | Bổ sung |
| Chặn approve khi các yêu cầu chưa được chấp nhận | Chưa có cơ chế đầy đủ như thiết kế này | Bắt buộc kiểm tra trong transaction |
| Lịch sử xét duyệt toàn hồ sơ | Có | Giữ và bổ sung lịch sử kiểm tra chi tiết |
| Thỏa thuận, signing session, audit ký | Có | Tái sử dụng, không thiết kế lại |

Tạo tài liệu này không thay đổi schema, API hoặc dữ liệu đang chạy. Khi triển khai cần migration bổ sung an toàn, ánh xạ tài liệu cũ sang yêu cầu mới và giữ lịch sử. Không tự chuyển file cũ thành đã xác minh chỉ vì hồ sơ trước đó đã được duyệt; cần chính sách chuyển đổi nêu rõ phạm vi quyết định cũ hoặc yêu cầu Admin kiểm tra lại.
