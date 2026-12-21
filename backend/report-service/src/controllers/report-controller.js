function createReportController(service) {
  return {
    summary: async (req, res, next) => {
      try {
        res.json({ ...await service.getSummary(req.query), ...await service.freshness() });
      } catch (error) {
        next(error);
      }
    },
    revenue: async (req, res, next) => {
      try {
        res.json({ ...await service.getRevenue(req.query), ...await service.freshness() });
      } catch (error) {
        next(error);
      }
    },
    exportData: async (req, res, next) => {
      try {
        const data = await service.getExportData(req.query), metadata = await service.freshness();
        res.json({ ...data, ...metadata, overviewRows: [...data.overviewRows,
          { "Chỉ tiêu": "Lưu ý độ mới dữ liệu", "Giá trị": metadata.warnings.map(w => w.message).join(" ") },
          { "Chỉ tiêu": "Cập nhật projection gần nhất", "Giá trị": metadata.dataStatus.lastProjectionUpdate || "Chưa có" },
        ] });
      } catch (error) {
        next(error);
      }
    },
  };
}

module.exports = {
  createReportController,
};
