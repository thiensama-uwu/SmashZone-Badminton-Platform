module.exports = [
  {
    id: "court_viettel",
    name: "Sân Demo A",
    legacyName: "Sân Cầu Lông Quân Khu 5 Đà Nẵng",
    latitude: 16.06,
    longitude: 108.21,
  },
  {
    id: "court_celadon",
    name: "Sân Demo B",
    legacyName: "Sân Cầu Lông Chi Lăng Đà Nẵng",
    latitude: 16.072,
    longitude: 108.215,
  },
  {
    id: "court_lananh",
    name: "Sân Demo C",
    legacyName: "Sân Cầu Lông Sơn Trà Đà Nẵng",
    latitude: 16.094,
    longitude: 108.227,
  },
  {
    id: "court_phutho",
    name: "Sân Demo D",
    legacyName: "Nhà Thi Đấu Tiên Sơn Đà Nẵng",
    latitude: 16.135,
    longitude: 108.24,
  },
].map((c) => ({
  ...c,
  address: `Vị trí mô phỏng ${c.name.at(-1)} — khu vực Đà Nẵng (sân giả lập)`,
  description:
    "Sân giả lập phục vụ demo; không đại diện cho cơ sở kinh doanh ngoài đời.",
  imageUrl: "/courts/default-court.svg",
}));
