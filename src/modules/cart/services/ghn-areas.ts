import wardIds from '../data/ghn-wards.json' with { type: 'json' };

/** Mã phường/xã của GHN theo tỉnh và tên phường/xã hiện hành; làm mới bằng scripts/ghn-addresses.mjs. */
const WARD_IDS: Record<string, Record<string, number>> = wardIds;

/**
 * Tỉnh đang dùng hoặc tỉnh cũ trước sáp nhập -> tỉnh hiện hành và phường trung tâm.
 * Phường trung tâm thay cho địa chỉ chỉ có tên tỉnh hoặc còn ghi tên phường cũ.
 */
const PROVINCES: Record<string, [province: string, centralWard: string]> = {
  'Hà Nội': ['Hà Nội', 'Phường Hoàn Kiếm'],
  'Hải Phòng': ['Hải Phòng', 'Phường Hồng Bàng'],
  'Hải Dương': ['Hải Phòng', 'Phường Hải Dương'],
  'Đà Nẵng': ['Đà Nẵng', 'Phường Hải Châu'],
  'Quảng Nam': ['Đà Nẵng', 'Phường Tam Kỳ'],
  'TP. Hồ Chí Minh': ['TP. Hồ Chí Minh', 'Phường Sài Gòn'],
  'Bình Dương': ['TP. Hồ Chí Minh', 'Phường Thủ Dầu Một'],
  'Bà Rịa - Vũng Tàu': ['TP. Hồ Chí Minh', 'Phường Vũng Tàu'],
  'Cần Thơ': ['Cần Thơ', 'Phường Ninh Kiều'],
  'Sóc Trăng': ['Cần Thơ', 'Phường Sóc Trăng'],
  'Hậu Giang': ['Cần Thơ', 'Phường Vị Thanh'],
  'Huế': ['Huế', 'Phường Thuận Hóa'],
  'Thừa Thiên Huế': ['Huế', 'Phường Thuận Hóa'],
  'Lâm Đồng': ['Lâm Đồng', 'Phường Xuân Hương - Đà Lạt'],
  'Đắk Nông': ['Lâm Đồng', 'Phường Bắc Gia Nghĩa'],
  'Bình Thuận': ['Lâm Đồng', 'Phường Phan Thiết'],
  'Đắk Lắk': ['Đắk Lắk', 'Phường Buôn Ma Thuột'],
  'Phú Yên': ['Đắk Lắk', 'Phường Tuy Hòa'],
  'Gia Lai': ['Gia Lai', 'Phường Pleiku'],
  'Bình Định': ['Gia Lai', 'Phường Quy Nhơn'],
  'Khánh Hòa': ['Khánh Hòa', 'Phường Nha Trang'],
  'Ninh Thuận': ['Khánh Hòa', 'Phường Phan Rang'],
  'Quảng Ngãi': ['Quảng Ngãi', 'Phường Cẩm Thành'],
  'Kon Tum': ['Quảng Ngãi', 'Phường Kon Tum'],
  'Quảng Trị': ['Quảng Trị', 'Phường Đông Hà'],
  'Quảng Bình': ['Quảng Trị', 'Phường Đồng Hới'],
  'Đồng Nai': ['Đồng Nai', 'Phường Trấn Biên'],
  'Bình Phước': ['Đồng Nai', 'Phường Đồng Xoài'],
  'Tây Ninh': ['Tây Ninh', 'Phường Tân Ninh'],
  'Long An': ['Tây Ninh', 'Phường Long An'],
  'Vĩnh Long': ['Vĩnh Long', 'Phường Long Châu'],
  'Bến Tre': ['Vĩnh Long', 'Phường Bến Tre'],
  'Trà Vinh': ['Vĩnh Long', 'Phường Trà Vinh'],
  'Đồng Tháp': ['Đồng Tháp', 'Phường Cao Lãnh'],
  'Tiền Giang': ['Đồng Tháp', 'Phường Mỹ Tho'],
  'An Giang': ['An Giang', 'Phường Long Xuyên'],
  'Kiên Giang': ['An Giang', 'Phường Rạch Giá'],
  'Cà Mau': ['Cà Mau', 'Phường An Xuyên'],
  'Bạc Liêu': ['Cà Mau', 'Phường Bạc Liêu'],
  'Lào Cai': ['Lào Cai', 'Phường Lào Cai'],
  'Yên Bái': ['Lào Cai', 'Phường Yên Bái'],
  'Thái Nguyên': ['Thái Nguyên', 'Phường Phan Đình Phùng'],
  'Bắc Kạn': ['Thái Nguyên', 'Phường Bắc Kạn'],
  'Phú Thọ': ['Phú Thọ', 'Phường Việt Trì'],
  'Vĩnh Phúc': ['Phú Thọ', 'Phường Vĩnh Yên'],
  'Hòa Bình': ['Phú Thọ', 'Phường Hòa Bình'],
  'Bắc Ninh': ['Bắc Ninh', 'Phường Kinh Bắc'],
  'Bắc Giang': ['Bắc Ninh', 'Phường Bắc Giang'],
  'Hưng Yên': ['Hưng Yên', 'Phường Phố Hiến'],
  'Thái Bình': ['Hưng Yên', 'Phường Thái Bình'],
  'Ninh Bình': ['Ninh Bình', 'Phường Hoa Lư'],
  'Nam Định': ['Ninh Bình', 'Phường Nam Định'],
  'Hà Nam': ['Ninh Bình', 'Phường Phủ Lý'],
  'Tuyên Quang': ['Tuyên Quang', 'Phường Minh Xuân'],
  'Hà Giang': ['Tuyên Quang', 'Phường Hà Giang 1'],
  'Sơn La': ['Sơn La', 'Phường Tô Hiệu'],
  'Điện Biên': ['Điện Biên', 'Phường Điện Biên Phủ'],
  'Lai Châu': ['Lai Châu', 'Phường Tân Phong'],
  'Cao Bằng': ['Cao Bằng', 'Phường Thục Phán'],
  'Lạng Sơn': ['Lạng Sơn', 'Phường Lương Văn Tri'],
  'Quảng Ninh': ['Quảng Ninh', 'Phường Hồng Gai'],
  'Thanh Hóa': ['Thanh Hóa', 'Phường Hạc Thành'],
  'Nghệ An': ['Nghệ An', 'Phường Thành Vinh'],
  'Hà Tĩnh': ['Hà Tĩnh', 'Phường Thành Sen'],
};

export interface GhnArea {
  province: string;
  ward: string;
  wardId: number;
}

const normalize = (name: string) =>
  name
    .toLocaleLowerCase('vi')
    .replaceAll('đ', 'd')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const provinceKey = (name: string) => normalize(name).replace(/^(tinh|thanh pho|tp) /, '');
const wardKey = (name: string) => normalize(name).replace(/^(phuong|xa|dac khu|thi tran|quan|huyen|thi xa|thanh pho|tp|p|x) /, '');

const PROVINCE_BY_KEY = new Map(Object.entries(PROVINCES).map(([name, current]) => [provinceKey(name), current]));

/** Danh sách tỉnh và phường/xã để người mua chọn khi đặt hàng. */
export const DELIVERY_AREAS = Object.entries(WARD_IDS).map(([province, wards]) => ({ province, wards: Object.keys(wards) }));

/** Tìm phường/xã theo mã GHN: khớp tên phường, rồi tên quận/huyện, cuối cùng là phường trung tâm của tỉnh. */
export function findGhnArea(address: { province: string; district?: string | null | undefined; ward?: string | undefined }): GhnArea | null {
  const [province, centralWard] = PROVINCE_BY_KEY.get(provinceKey(address.province)) ?? [];
  const wards = province && WARD_IDS[province];
  if (!wards || !centralWard) return null;
  const names = Object.keys(wards);
  const match = (name?: string | null) =>
    name ? (names.find((ward) => ward === name.trim()) ?? names.find((ward) => wardKey(ward) === wardKey(name))) : undefined;
  const ward = match(address.ward) ?? match(address.district) ?? centralWard;
  const wardId = wards[ward];
  return wardId ? { province, ward, wardId } : null;
}
