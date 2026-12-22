import { normalizeVietnamese, type AssistantTool } from './assistant.types.js';
import type { UserRole } from '../../generated/prisma/enums.js';
const docs = [
  { id: 'MOQ', roles: ['BUYER','VENDOR','ADMIN'], title: 'Số lượng đặt tối thiểu', content: 'MOQ là số lượng tối thiểu của một sản phẩm theo đơn vị bán. Kiểm tra số lượng muốn mua và tồn khả dụng; đơn giá chưa gồm phí giao hàng.' },
  { id: 'CHECKOUT', roles: ['BUYER','VENDOR','ADMIN'], title: 'Chính sách thanh toán', content: 'Có bốn phương thức: trả toàn bộ, đặt cọc, mua chịu một phần và mua chịu toàn bộ. Chính sách công khai của Vendor chưa xác nhận Buyer đủ điều kiện. Checkout kiểm tra báo giá chưa hết hạn, hạn mức khả dụng, sự chấp thuận chính sách, kỳ hạn và điều kiện từng Vendor.' },
  { id: 'CREDIT', roles: ['BUYER'], title: 'Đăng ký hạn mức', content: 'Buyer đăng ký hạn mức với từng nhà cung cấp, chờ duyệt và chấp thuận chính sách. Sau khi hoàn tất, kiểm tra điều kiện trên checkout. Theo dõi tiền còn nợ và ngày đến hạn tại trang Công nợ.' },
  { id: 'ORDER', roles: ['BUYER','VENDOR','ADMIN'], title: 'Đơn hàng và nghiệm thu', content: 'Đơn cha của Buyer gồm các đơn con theo Vendor. Vendor xử lý, chuẩn bị, giao hàng; Buyer nghiệm thu đơn đã giao. Trạng thái thanh toán và công nợ được xử lý theo phương thức đã xác nhận.' },
  { id: 'INVENTORY', roles: ['VENDOR'], title: 'Quản lý tồn kho', content: 'Tồn khả dụng bằng tồn thực tế trừ tồn đã giữ. So sánh với MOQ để phát hiện hàng cần chú ý. Sản phẩm phải gửi duyệt và có bản công bố để xuất hiện công khai.' },
  { id: 'DEMAND', roles: ['BUYER','VENDOR','ADMIN'], title: 'Dự báo nhu cầu AI-01', content: 'LightGBM Quantile dự báo nhu cầu theo mặt hàng, khu vực, 1–4 tuần. P50 là trung vị; P10 và P90 là các phân vị thể hiện bất định. Dự báo sử dụng dữ liệu tạo cho thực nghiệm. Chế độ Chỉ giao dịch ghi nhận hiển thị lịch sử và cam kết. Vendor được xem riêng cửa hàng; thị trường được tổng hợp theo ngưỡng bảo mật.' },
  { id: 'ADMIN', roles: ['ADMIN'], title: 'Quản trị và công nợ', content: 'Admin duyệt sản phẩm, quản lý danh mục và giám sát giao dịch. Tiền đã phân bổ, công nợ đã thu, tiền hoàn trả và công nợ còn lại là các chỉ tiêu khác nhau.' },
];
const tokens = (s: string): string[] => normalizeVietnamese(s).match(/[a-z0-9]+/g) ?? [];
export function retrieveKnowledge(query: string, role: UserRole) {
  const visible = docs.filter(d => d.roles.includes(role));
  const termLists = visible.map(d => tokens(d.title + ' ' + d.content));
  const avg = termLists.reduce((sum, t) => sum + t.length, 0) / termLists.length;
  return visible.map((d,i) => {
    const terms = termLists[i]!;
    const score = [...new Set(tokens(query))].reduce((sum,t) => {
      const df = termLists.filter(x => x.includes(t)).length;
      const tf = terms.filter(x => x === t).length;
      return sum + Math.log(1+(visible.length-df+0.5)/(df+0.5))*tf*2.2/(tf+1.2*(0.25+0.75*terms.length/avg));
    }, 0);
    return { id:d.id, title:d.title, content:d.content, score };
  }).filter(d => d.score > 0.4).sort((a,b)=>b.score-a.score).slice(0,3);
}
export const knowledgeTool: AssistantTool = {name:'search_knowledge_base',roles:['BUYER','VENDOR','ADMIN'],description:'Tra cứu hướng dẫn và chính sách nghiệp vụ nội bộ.',args:{query:{type:'STRING',description:'Câu hỏi nghiệp vụ'}},required:['query']};
