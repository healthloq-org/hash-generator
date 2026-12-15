const fs = require("fs");
const os = require("os");
const path = require("path");
const { version } = require("../package.json");
const { getSummary } = require("../services/healthMetrics");
const { getDataInObjectFormat } = require("../utils");
const { sendSupportDiagnostics } = require("../services/healthloq");
const logger = require("../logger");

const LOG_PATHS = [
  path.join(process.cwd(), "logs", "app.log"),
  path.join(process.cwd(), "logs", "stdout.log"),
  path.join(process.cwd(), "logs", "stderr.log"),
];

function readLastLines(filePath, n) {
  try {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    if (fileSize === 0) return [];

    // Read a chunk from the end large enough to contain N lines
    const chunkSize = Math.min(n * 300, fileSize);
    const buf = Buffer.alloc(chunkSize);
    const fd = fs.openSync(filePath, "r");
    fs.readSync(fd, buf, 0, chunkSize, fileSize - chunkSize);
    fs.closeSync(fd);

    const text = buf.toString("utf8");
    const lines = text.split("\n").filter((l) => l.trim());
    return lines.slice(-n);
  } catch {
    return [];
  }
}

function collectLogs(lines) {
  const result = {};
  for (const logPath of LOG_PATHS) {
    const name = path.basename(logPath);
    result[name] = readLastLines(logPath, lines);
  }
  return result;
}

async function collectReport(lines) {
  const cacheData = await getDataInObjectFormat();
  const cacheCount = Object.keys(cacheData || {}).length;

  return {
    collected_at: new Date().toISOString(),
    app_version: version,
    node_version: process.version,
    platform: process.platform,
    arch: process.arch,
    os_hostname: os.hostname(),
    os_release: os.release(),
    uptime_seconds: Math.floor(process.uptime()),
    memory_mb: {
      rss: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heap_used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      heap_total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
    },
    config: {
      port: process.env.PORT,
      docs_folder: process.env.ROOT_FOLDER_PATH,
      healthloq_api: process.env.REACT_APP_HEALTHLOQ_API_BASE_URL,
      log_level: process.env.LOG_LEVEL || "info",
    },
    sync_summary: getSummary(),
    subscription: global.subscriptionDetail || null,
    cache_entry_count: cacheCount,
    service_enabled: global.serviceEnabled,
    logs: collectLogs(lines),
  };
}

exports.getDiagnostics = async (req, res) => {
  try {
    const lines = Math.min(parseInt(req.query.lines) || 500, 5000);
    const report = await collectReport(lines);
    res.json({ status: "1", data: report });
  } catch (err) {
    logger.error({ err }, "support/getDiagnostics failed");
    res.status(500).json({ status: "0", message: err.message });
  }
};

exports.sendDiagnostics = async (req, res) => {
  try {
    const lines = Math.min(parseInt(req.body.lines) || 500, 5000);
    const issue_description = (req.body.issue_description || "").slice(0, 2000);

    const report = await collectReport(lines);

    const result = await sendSupportDiagnostics({
      issue_description,
      report,
      app_version: version,
    });

    if (result?.status === "1") {
      logger.info("Support diagnostics sent successfully");
      res.json({ status: "1", message: result.message || "Diagnostics sent to support." });
    } else {
      res.status(502).json({ status: "0", message: result?.message || "Failed to send diagnostics." });
    }
  } catch (err) {
    logger.error({ err }, "support/sendDiagnostics failed");
    res.status(500).json({ status: "0", message: err.message });
  }
};
