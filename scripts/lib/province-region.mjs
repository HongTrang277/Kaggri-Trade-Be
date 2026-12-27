/** Sales region of every province name in use before or after the 2025 mergers. */
const PROVINCES_BY_REGION = {
  NORTH: [
    'Hà Nội', 'Hải Phòng', 'Quảng Ninh', 'Bắc Ninh', 'Hưng Yên', 'Hải Dương', 'Thái Nguyên', 'Lào Cai', 'Sơn La',
    'Hòa Bình', 'Phú Thọ', 'Vĩnh Phúc', 'Nam Định', 'Ninh Bình', 'Thái Bình', 'Bắc Giang', 'Lạng Sơn', 'Hà Giang',
    'Cao Bằng', 'Điện Biên', 'Lai Châu', 'Yên Bái', 'Tuyên Quang', 'Bắc Kạn', 'Hà Nam',
  ],
  CENTRAL: [
    'Đà Nẵng', 'Huế', 'Thừa Thiên Huế', 'Quảng Nam', 'Quảng Ngãi', 'Bình Định', 'Phú Yên', 'Khánh Hòa', 'Ninh Thuận',
    'Bình Thuận', 'Nghệ An', 'Hà Tĩnh', 'Thanh Hóa', 'Quảng Bình', 'Quảng Trị', 'Lâm Đồng', 'Đắk Lắk', 'Đắk Nông',
    'Gia Lai', 'Kon Tum',
  ],
  SOUTH: [
    'Hồ Chí Minh', 'HCM', 'Cần Thơ', 'Bình Dương', 'Đồng Nai', 'Bà Rịa - Vũng Tàu', 'Long An', 'Tiền Giang', 'Bến Tre',
    'Vĩnh Long', 'Trà Vinh', 'Đồng Tháp', 'An Giang', 'Kiên Giang', 'Hậu Giang', 'Sóc Trăng', 'Bạc Liêu', 'Cà Mau',
    'Tây Ninh', 'Bình Phước',
  ],
};

const rows = Object.entries(PROVINCES_BY_REGION)
  .flatMap(([region, names]) => names.map((name) => `('${name}', '${region}')`))
  .join(', ');

/**
 * SQL to put after JOIN or LEFT JOIN: gives `prov."regionCode"` for the delivery province of the parent order `po`.
 * The provinces table only lists the provinces that vendors ship from, so it cannot place every delivery address.
 */
export const DELIVERY_REGION = `(VALUES ${rows}) AS prov(name, "regionCode")
  ON LOWER(prov.name) = REGEXP_REPLACE(LOWER(TRIM(po."deliveryAddressSnapshot"->>'province')), '^(tỉnh |thành phố |tp\\.? ?)', '')`;
