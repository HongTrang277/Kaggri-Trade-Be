# Báo cáo thực nghiệm – Đánh giá mô hình dự báo nhu cầu và nguồn cung (phục vụ mục 3.5.7)

> **Phạm vi và cảnh báo.** Mọi kết quả dưới đây được đo trên **dữ liệu mô phỏng** dựng theo cấu trúc và
> nghiệp vụ Kaggri (Kaggri chưa có lịch sử giao dịch). Kết quả chứng minh **tính khả thi** của phương pháp,
> không phải hiệu quả trên dữ liệu thực hay trên toàn thị trường nông sản. Không số liệu nào được chỉnh tay;
> tất cả được sinh bởi `run_pipeline.py` (bảng đầy đủ: `outputs/quick/report_tables.md`, `outputs/full/report_tables.md`).

- Mã nguồn: Backend `kaggri-Trade-Be` nhánh `features/Vendor-Credit` commit `c3dc8a7` (phân hệ đặt trong nhánh local
  `feature/demand-supply-forecasting`, chưa commit); Frontend `Kaggri-Trade-Fe` nhánh `main` commit `52b7b84`.
- Môi trường: Windows 11, CPU, Python 3.12.10, LightGBM 4.6.0, pandas 2.3.3, numpy 1.26.4, scipy 1.16.1. Seed 20261128.
- Chế độ chính **quick** (3 mốc rolling-origin, 500 lượt Monte Carlo); chế độ **full** (9 mốc hằng tuần, 1.000 lượt) để kiểm tra độ ổn định.

## 1. Dữ liệu thực nghiệm

| Thành phần | Quy mô |
|---|---|
| Vendor / Vendor trong phạm vi kg | 50 / 45 (5 Vendor chỉ bán hoa – cây, đơn vị không quy đổi kg) |
| Sản phẩm / trong phạm vi | 285 / 250 (đơn vị KG) – 8 nhóm nông sản |
| Chuỗi nhu cầu (Vendor × nhóm × khu vực giao) | 161 |
| Chuỗi nguồn cung (Vendor × nhóm × kho) | 75 |
| Lịch sử | 156 tuần (04/12/2023 – 29/11/2026) |
| Sổ đơn / nhu cầu tuần / kế hoạch (phiên bản) / hàng nhập | 65.188 / 60.049 / 19.876 / 18.669 dòng |

Tỷ lệ tuần không phát sinh nhu cầu: 14,5% (nông sản khô ~40%). Tỷ lệ đơn bị từ chối do thiếu hàng: 6–11% hàng khô,
~22% hàng tươi. Chi tiết cơ chế và hạn chế: `docs/DATASET.md`.

## 2. Thiết kế đánh giá

- **Mốc dự báo T** = đầu tuần T, chỉ dùng thông tin phát sinh ≤ tuần T−1; tầm h = 1..4, tuần mục tiêu t = T+h−1
  là **tuần giao hàng dự kiến**.
- **Chia theo thời gian**: huấn luyện giai đoạn 1 (nhãn < tuần 128) → validation mốc 128–140 (early stopping,
  hiệu chỉnh khoảng conformal, phân vị sai số baseline) → huấn luyện lại với nhãn < 144 (số vòng cố định) →
  **kiểm thử mốc 144, 148, 152** (quick) hoặc 144…152 (full), đều có đủ 4 tuần quan sát. Tập kiểm thử không dùng
  để chọn mô hình hay hiệu chỉnh.
- **Kiểm soát rò rỉ** (tự động, 33/33 kiểm tra đạt): đặc trưng không đổi khi xáo trộn toàn bộ dữ liệu ≥ T; nhu cầu đã
  cam kết tái tạo theo `created_week`/`cancelled_week`; kế hoạch cung ứng lấy phiên bản có `created_week ≤ T−1`;
  tỷ lệ thực hiện chỉ ước lượng trên kế hoạch đã kết thúc (tuần kế hoạch + 6 ≤ T−1); nhãn huấn luyện không vượt ranh giới.
- **Cùng mẫu cho mọi phương pháp**: cùng chuỗi, mốc, tầm. Chuỗi có < 4 tuần lịch sử được gắn
  `INSUFFICIENT_HISTORY` và **không** dự báo bằng mô hình (40 dòng kiểm thử quick bị loại khỏi mọi phương pháp).
- **Chỉ số**: MAE, RMSE, WAPE = Σ|y − P50|/Σ|y| (N/A khi mẫu số bằng 0), Bias = (ΣP50 − Σy)/Σy, Pinball
  trung bình (P10, P50, P90), độ bao phủ P10–P90 (danh nghĩa 80%), độ rộng khoảng trung bình, thời gian.
- Baseline có khoảng dự báo từ phân vị 10%/90% của sai số chuẩn hóa trên validation (theo tầm) để so sánh Pinball/bao phủ.

## 3. Cấu hình mô hình

**Nhu cầu – LightGBM Quantile toàn cục**: 3 mô hình (α = 0,1 / 0,5 / 0,9), mỗi mô hình phục vụ 4 tầm qua đặc
trưng `h`; một mô hình chung cho mọi Vendor/nhóm/khu vực. Biến mục tiêu = nhu cầu bổ sung chuẩn hóa
(D − C)/s, với C là nhu cầu đã cam kết tại T và s là trung bình 26 tuần (≥ MOQ); dự báo tổng = C + s·q̂ nên không
tính trùng phần cam kết. learning_rate 0,05; num_leaves 31; min_data_in_leaf 40; feature_fraction 0,85;
bagging 0,8; λ2 = 1; early stopping 100 vòng → số vòng tốt nhất P10/P50/P90 = 248 / 105 / 243. Không tìm kiếm
siêu tham số. 39 đặc trưng: trễ 1–4 tuần, trung bình/độ lệch trượt, tỷ lệ tuần 0, xu hướng, cùng kỳ năm trước, cam
kết, giá (so với 26 tuần và với nhóm), độ phủ tồn kho, hết hàng/từ chối gần đây, lịch (tuần, tháng, Tết, lễ), chỉ
số thị trường nhóm × khu vực (hỗ trợ Vendor mới), thang đo, số tuần lịch sử, nhóm hàng, khu vực, tỉnh kho, loại hình.
Hiệu chỉnh khoảng: Conformalized Quantile Regression theo (tầm, nhóm lịch sử).

**Nguồn cung – Kế hoạch + Empirical Bayes + Monte Carlo (EB-MC)**: tỷ lệ thực hiện trung bình theo (nhóm, độ chắc
chắn); hệ số tin cậy Vendor co rút Normal-Normal về 1; xác suất thất bại co rút Beta-Binomial và phân phối độ lệch thời
gian (−1…+6 tuần) co rút Dirichlet-Multinomial – độ mạnh prior chọn bằng marginal likelihood trên lịch sử; xác suất thất
bại được cập nhật hậu nghiệm khi kế hoạch đã trễ; giao tách đợt; cú sốc chung theo (nhóm, tuần) dùng chung giữa Vendor
trong cùng kịch bản; bootstrap nguồn cung ngoài kế hoạch và **kế hoạch chưa khai báo tại T** (đo trên các mốc quá
khứ: hàng nhập trong 4 tuần sau mốc đến từ kế hoạch tạo sau mốc). 500 (quick) / 1.000 (full) kịch bản. Baseline:
**PLAN** (dùng nguyên sản lượng kế hoạch, đúng hạn) và **PLAN×RATIO** (× tỷ lệ thực hiện trung bình lịch sử của Vendor).

## 4. Kết quả dự báo nhu cầu

### 4.1 Toàn bộ tập kiểm thử (quick, 1.720 mẫu)

| Phương pháp | MAE | RMSE | WAPE | Bias | Pinball TB | Bao phủ P10–P90 | Độ rộng TB |
|---|---:|---:|---:|---:|---:|---:|---:|
| **LightGBM Quantile (đã hiệu chỉnh)** | 1.200,4 | 3.652,3 | **0,374** | −18,4% | **387,0** | 76,2% | 3.515,3 |
| LightGBM Quantile (chưa hiệu chỉnh) | 1.200,4 | 3.652,3 | 0,374 | −18,4% | 386,6 | 72,1% | 3.393,3 |
| Moving Average (4 tuần) | 1.523,6 | 4.238,0 | 0,475 | −4,4% | 510,1 | 71,8% | 5.301,5 |
| Seasonal Naive (52 tuần) | 1.820,5 | 5.796,1 | 0,568 | −17,9% | 585,9 | 75,5% | 5.671,0 |

Chế độ full (5.124 mẫu, 9 mốc): WAPE 0,367 / 0,456 / 0,557; Pinball 374,7 / 485,0 / 568,6; bao phủ 76,5% / 72,6% / 76,1%
(LightGBM / MA4 / Seasonal Naive) – thứ hạng không đổi.

### 4.2 Theo tầm dự báo (quick)

| h | LGBM WAPE | MA4 WAPE | SNaive WAPE | LGBM Pinball | MA4 Pinball | LGBM bao phủ | MA4 bao phủ |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0,343 | 0,483 | 0,638 | 338,6 | 496,9 | 77,2% | 73,0% |
| 2 | 0,386 | 0,436 | 0,610 | 413,2 | 497,2 | 77,2% | 71,9% |
| 3 | 0,362 | 0,505 | 0,471 | 367,2 | 528,8 | 74,7% | 71,6% |
| 4 | 0,405 | 0,479 | 0,555 | 429,1 | 517,4 | 75,8% | 70,7% |

Full: WAPE LightGBM tăng đều theo tầm 0,322 → 0,370 → 0,375 → 0,400; MA4 0,453 / 0,444 / 0,467 / 0,460.

### 4.3 Theo nhóm nông sản, khu vực, nhóm Vendor (quick, WAPE LightGBM vs MA4)

Rau củ 0,446 vs 0,504 · Trái cây 0,372 vs 0,496 · Gạo 0,289 vs 0,439 · Nấm 0,437 vs 0,478 · Gia vị 0,442 vs 0,528 ·
Nông sản khô 0,662 vs 0,895 · Trà – cà phê 0,328 vs 0,378 · Phụ phẩm 0,326 vs 0,377. Khu vực: Bắc 0,454 vs 0,597;
Trung – Tây Nguyên 0,349 vs 0,461; Nam 0,357 vs 0,421. LightGBM tốt hơn ở cả 8 nhóm và 3 khu vực, nhưng độ bao
phủ dao động 71–84% giữa các nhóm (rau củ 71,2%, trà – cà phê 71,7%).

Vendor ít lịch sử (4–12 tuần, full 248 mẫu): WAPE 0,475 (MA4 0,557); khoảng chưa hiệu chỉnh chỉ bao phủ 71,0%, sau
hiệu chỉnh theo nhóm lịch sử đạt 85,9% – khoảng **rộng hơn tương đối** cho Vendor ít dữ liệu.

### 4.4 Cấp toàn sàn (tổng theo nhóm hàng × tuần, 96 điểm quick)

| Phương pháp | WAPE | Bias |
|---|---:|---:|
| LightGBM (tổng P50) | 0,213 | −18,4% |
| MA4 (tổng điểm) | **0,185** | −4,4% |
| Seasonal Naive | 0,282 | −17,9% |

**Ở cấp toàn sàn MA4 tốt hơn LightGBM** (full: 0,175 vs 0,203). Nguyên nhân: P50 là trung vị của từng chuỗi lệch
phải, tổng các trung vị thấp hơn tổng thực tế (−17 đến −18%). Vì vậy tổng P50 chỉ được công bố như **chỉ số tổng
hợp**, không phải trung vị toàn sàn; nếu Admin cần tổng khối lượng, nên bổ sung dự báo kỳ vọng (mean) hoặc kịch bản
đồng thời.

## 5. Kết quả dự báo nguồn cung

### 5.1 Toàn bộ tập kiểm thử (quick, 836 mẫu)

| Phương pháp | MAE | RMSE | WAPE | Bias | Pinball TB | Bao phủ P10–P90 | Độ rộng TB |
|---|---:|---:|---:|---:|---:|---:|---:|
| **EB-MC (đã hiệu chỉnh)** | 2.741,2 | 10.284,1 | **0,519** | −13,2% | **941,3** | 81,2% | 11.073,5 |
| EB-MC (chưa hiệu chỉnh) | 2.741,2 | 10.284,1 | 0,519 | −13,2% | 935,1 | 80,9% | 10.832,5 |
| PLAN | 3.658,9 | 13.830,6 | 0,692 | −8,7% | 1.306,4 | 75,6% | 9.841,3 |
| PLAN×RATIO | 3.351,7 | 13.111,1 | 0,634 | −21,5% | 1.236,9 | 73,7% | 9.663,1 |

Full (2.504 mẫu): WAPE 0,508 / 0,670 / 0,613; bao phủ 82,7% / 75,5% / 73,9%.

### 5.2 Theo tầm dự báo (full, 626 mẫu mỗi tầm)

| h | EB-MC WAPE | PLAN WAPE | PLAN×RATIO WAPE | EB-MC bao phủ | EB-MC Bias |
|---|---:|---:|---:|---:|---:|
| 1 | 0,387 | 0,585 | 0,511 | 85,0% | −1,6% |
| 2 | 0,559 | 0,699 | 0,634 | 85,5% | −15,0% |
| 3 | 0,557 | 0,733 | 0,675 | 81,5% | −17,6% |
| 4 | 0,531 | 0,668 | 0,633 | 78,8% | −27,9% |

Thiên lệch âm tăng theo tầm: thành phần "kế hoạch chưa khai báo" chưa bù đủ phần kế hoạch sẽ tạo sau mốc.
Không có thành phần này, thử nghiệm phát triển cho bias tuần 4 là −48% (quick).

### 5.3 Phân nhóm (quick)

- Theo nhóm hàng, EB-MC có WAPE thấp nhất ở cả 8 nhóm; với nông sản khô chênh lệch không đáng kể (0,771 vs 0,774
  của PLAN×RATIO). Bao phủ thiếu ở rau củ (68,6%) và nấm (70,0%), thừa ở nông sản khô (95,3%), gạo (92,0%).
- Vendor ít lịch sử (< 5 kế hoạch đã kết thúc): WAPE 0,766 nhưng bao phủ 83,9%, trong khi baseline chỉ 53,6–55,4% –
  EB co rút về nhóm hàng giữ được khoảng hợp lý cho Vendor mới.
- Tuần không có kế hoạch đã khai báo (`NO_DECLARED_PLAN`, 27 mẫu): baseline luôn dự báo 0 (WAPE 1,0); EB-MC 0,905.
- Cấp toàn sàn theo nhóm (phân vị tính lại từ kịch bản đồng thời, chưa hiệu chỉnh): WAPE 0,368, bao phủ 81,2%
  (full 0,337 / 84,4%); baseline điểm WAPE 0,533 / 0,502.

## 6. Thời gian thực thi (CPU, giây)

| Công đoạn | quick | full |
|---|---:|---:|
| Sinh dữ liệu mô phỏng | 2,03 | – (dùng lại) |
| Tạo đặc trưng (156 mốc × 4 tầm, ~70 nghìn dòng) | 0,99 | 0,89 |
| Huấn luyện LightGBM giai đoạn 1 (3 mô hình, early stopping) | 2,55 | 2,55 |
| Huấn luyện mô hình đánh giá / mô hình cuối (3 mô hình) | 1,82 / 2,02 | 1,77 / 2,08 |
| Suy luận nhu cầu: tập kiểm thử / 4 tuần tới | 0,020 (1.720 dòng) / 0,015 | 0,037 (5.124 dòng) / 0,017 |
| Nguồn cung: ước lượng EB + Monte Carlo trên tập kiểm thử | 0,28 + 0,29 (3 mốc, 500 kịch bản) | 1,10 + 1,31 (9 mốc, 1.000 kịch bản) |
| Nguồn cung 4 tuần tới (toàn bộ 75 chuỗi) | 0,19 | 0,22 |
| Toàn bộ pipeline | ~17 | ~18 |

## 7. Kết quả dự báo của Vendor đại diện

Lựa chọn **trước khi xem kết quả kiểm thử**, theo đặc điểm dữ liệu tuần 0–143: trong các chuỗi đủ lịch sử, giao ở
khu vực sở tại và có kế hoạch cung ứng, chọn chuỗi gần trung vị nhất theo (log mức nhu cầu, tỷ lệ tuần 0, hệ số
biến thiên). Kết quả: **VND017 – Hạt Lành Bình Minh (HTX, kho Đà Nẵng), nhóm Nông sản khô, giao Miền Trung – Tây Nguyên**
(TB 468 kg/tuần, CV 0,71; trung vị tổng thể 419 kg/tuần, CV 0,77).

Dự báo từ mốc 30/11/2026 (kg):

| Tuần | Đã cam kết | Nhu cầu P10 / P50 / P90 | Kế hoạch đã khai báo | Nguồn cung P10 / P50 / P90 | Cân đối (gộp mọi khu vực giao của Vendor) |
|---|---:|---|---:|---|---|
| 30/11 | 437 | 488 / 676 / 1.102 | 0 | 0 / 245 / 416 | Nguy cơ tồn đọng |
| 07/12 | 467 | 533 / 766 / 1.155 | 1.000 | 0 / 605 / 1.095 | Nguy cơ tồn đọng |
| 14/12 | 326 | 416 / 618 / 996 | 0 | 0 / 0 / 983 | Có thể tồn đọng |
| 21/12 | 0 | 94 / 307 / 730 | 560 | 0 / 476 / 1.246 | Có thể tồn đọng |

Tồn kho đầu kỳ 9.370 kg so với nhu cầu P50 ~780 kg/tuần (mọi khu vực) → độ phủ > 10 tuần ngưỡng hàng khô, nên
nhãn là tồn đọng chứ không phải thiếu hàng. Trên tập kiểm thử (h = 1, 12 tuần), WAPE của chuỗi này là 0,393 (nhu cầu)
và 0,520 (nguồn cung), bao phủ 11/12 và 10/12 tuần.

Biểu đồ: `outputs/quick/figures/bieu_do_1_du_bao_nhu_cau.png`, `bieu_do_2_du_bao_nguon_cung.png` (300 DPI). Đoạn
kiểm thử vẽ dự báo **tầm 1 tuần** từ các mốc trượt hằng tuần 144–155 của cùng mô hình đánh giá (không huấn luyện lại).

## 8. Tổng hợp toàn sàn và cân đối 4 tuần tới

- Nguồn cung toàn sàn theo nhóm: cộng 500 kịch bản đồng thời của 75 chuỗi rồi tính lại phân vị.
- Nhu cầu toàn sàn: tổng đã cam kết, tổng P50 (chỉ số tổng hợp) và cận đồng biến (tổng P10, tổng P90). Không coi là phân vị.
- Cân đối chỉ theo từng nhóm hàng (`marketplace_balance_by_category_next_4_weeks.csv`); tổng kg mọi nhóm chỉ là thống kê.
  Kết quả mốc 30/11/2026: Trà – cà phê dư thừa cả 4 tuần (tồn 231 tấn so với nhu cầu ~24 tấn/tuần); Trái cây dư ở 3/4 tuần;
  Nông sản khô dư ở tuần 2; các nhóm khác cân đối ở cấp sàn. Ở cấp Vendor (75 cặp Vendor × nhóm, tuần 4): 14 nguy cơ
  thiếu hàng, 36 có thể thiếu hàng (kịch bản cung P10 – cầu P90), 15 nguy cơ tồn đọng, 9 có thể tồn đọng, 1 cân đối.
  Thiếu hụt cục bộ của Vendor có thể bị che bởi dư thừa của Vendor khác khi nhìn cấp sàn.
- Kịch bản ứng suất (cung P10 + cầu P90) là bi quan: cầu P90 của Vendor là tổng P90 các khu vực (giả định đồng biến)
  nên số nhãn "có thể thiếu hàng" mang tính thận trọng. Không công bố xác suất thiếu/dư vì chưa có phân phối đồng thời cung – cầu.
- Bảng toàn sàn có cột `publishable_to_vendors` (≥ 3 Vendor đóng góp) để hỗ trợ phân quyền.

## 9. Nhận xét

1. LightGBM Quantile toàn cục giảm WAPE nhu cầu khoảng 21% so với MA4 (0,374 vs 0,475) và Pinball khoảng 24%, ổn định ở
   cả 4 tầm, 8 nhóm hàng và khi đánh giá 9 mốc. Đặc trưng quan trọng nhất: tỷ lệ tuần 0 gần đây, mức 26 tuần, giá tương đối,
   nhóm hàng, tỉnh kho, tầm dự báo, cùng kỳ năm trước, độ phủ tồn kho, tuần Tết, nhu cầu đã cam kết.
2. Độ bao phủ nhu cầu sau hiệu chỉnh 76,2% (quick) / 76,5% (full), **thấp hơn danh nghĩa 80%**; hiệu chỉnh conformal trên
   validation cải thiện 4 điểm phần trăm nhưng không đủ do dịch chuyển phân phối giữa validation và kiểm thử.
3. P50 lệch thấp (−18%) vì là trung vị của phân phối lệch phải; với WAPE và cấp chuỗi điều này phù hợp, nhưng làm MA4 tốt hơn ở cấp tổng.
4. EB-MC giảm WAPE nguồn cung ~25% so với PLAN và ~18% so với PLAN×RATIO, bao phủ 81–83%. Lợi ích lớn nhất đến từ mô hình hóa
   độ trễ, kế hoạch trễ hạn và kế hoạch chưa khai báo; với nông sản khô EB-MC chỉ ngang PLAN×RATIO.
5. Bao phủ không đồng đều giữa các nhóm (rau, nấm thiếu; gạo, nông sản khô thừa) – hiệu chỉnh hiện chỉ theo tầm và mức lịch sử.

## 10. Hạn chế

- Dữ liệu mô phỏng; quy luật sinh dữ liệu do nhóm giả định, có thể thuận lợi cho mô hình đặc trưng hơn dữ liệu thực.
- Chỉ sản phẩm đơn vị KG; nhóm Hoa và cây trồng chưa được dự báo.
- Nhu cầu bị chặn khi hết hàng chỉ phản ánh một phần: mục tiêu là nhu cầu **quan sát được** (gồm đơn bị từ chối), không phải nhu cầu tiềm ẩn.
- Tổng hợp nhu cầu toàn sàn chưa có phân vị hợp lệ (không có phân phối đồng thời); cân đối cung cầu dựa trên kịch bản, không có xác suất.
- Thiên lệch âm của nguồn cung ở tầm 3–4 tuần; bao phủ nhu cầu dưới 80%.
- Khu vực kho = tỉnh trong hồ sơ Vendor (chưa có bảng kho); phạm vi giao hàng mô phỏng.
- 3 mốc kiểm thử (quick) cho sai số thống kê lớn ở cấp nhóm nhỏ; full (9 mốc) cho kết luận tương tự.
- Không tối ưu siêu tham số (chủ đích của MVP).

## 11. Tái lập

```powershell
cd kaggri-Trade-Be\forecasting
pip install -r requirements.txt
python run_pipeline.py --config configs/quick.toml
python run_pipeline.py --config configs/full.toml --reuse-data
python -m unittest discover -s tests -v
```
