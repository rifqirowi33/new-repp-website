const fs = require("fs");
const path = require("path");

// Jika file hasil bundle berada di dalam folder `dist/`, arahkan log ke root proyek (`..`)
const baseDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();
const projectRoot =
  path.basename(baseDir) === "dist" ? path.resolve(baseDir, "..") : baseDir;

const LOG_DIR = path.join(projectRoot, "logs");
const LOG_FILE = path.join(LOG_DIR, "server.log");

function ensureLogDir() {
  try {
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
    return true;
  } catch {
    return false;
  }
}

function timestamp() {
  return new Date().toISOString().replace("T", " ").split(".")[0];
}

function write(level, message, meta = {}) {
  const safeMeta =
    meta && typeof meta === "object" && Object.keys(meta).length > 0
      ? ` ${JSON.stringify(meta)}`
      : "";
  const line = `${timestamp()} [${level.toUpperCase()}] ${message}${safeMeta}\n`;

  // Selalu tampilkan ke console/stdout agar mudah dipantau di log server
  console.log(line.trim());

  // Coba tulis ke file log; jika gagal di filesystem/proot, jangan sampai mematikan aplikasi
  try {
    if (ensureLogDir()) {
      fs.appendFileSync(LOG_FILE, line, "utf8");
    }
  } catch {
    // Abaikan error tulis file log agar request tetap berjalan normal
  }
}

const logger = {
  info: (msg, meta) => write("INFO", msg, meta),
  warn: (msg, meta) => write("WARN", msg, meta),
  error: (msg, meta) => write("ERROR", msg, meta),
};

module.exports = logger;