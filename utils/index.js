const fs = require("fs");
const path = require("path");
const { syncHash, getSubscriptionDetail, syncDocToolLogs, publisherScriptIsRunningOrNot } = require("../services/healthloq");
const { scanDirectory } = require("../services/fileScanner");
const { hashFile, hashFileSync } = require("../services/hasher");
const { logSuccess, logFailure, logCached, getFailedFiles } = require("../services/healthMetrics");
const { isEqual } = require("date-fns");
const logger = require("../logger");
const packageJson = require("../package.json");

// ---------------------------------------------------------------------------
// Storage helpers (backed by SQLite via global.localStorage)
// ---------------------------------------------------------------------------

/**
 * Return stored publisher hash data as an array.
 */
exports.getData = async (fileName) => {
  let data = [];
  try {
    const raw = localStorage.getItem(fileName || "data");
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed) data = Object.values(parsed);
  } catch (_) {}
  return data;
};

/**
 * Return stored publisher hash data as an object keyed by inode.
 */
exports.getDataInObjectFormat = async (fileName) => {
  let data = {};
  try {
    const raw = localStorage.getItem(fileName || "data");
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed) data = parsed;
  } catch (_) {}
  return data;
};

/**
 * Persist an array of file records, keyed by inode.
 */
exports.setData = (data, fileName) =>
  localStorage.setItem(
    fileName || "data",
    JSON.stringify(
      Object.fromEntries(data?.map((item) => [item?.state?.ino, item]))
    )
  );

// ---------------------------------------------------------------------------
// Misc helpers
// ---------------------------------------------------------------------------

exports.sort = (prop, arr) => {
  const keys = prop.split(".");
  arr.sort((a, b) => {
    let av = a;
    let bv = b;
    for (const k of keys) { av = av?.[k]; bv = bv?.[k]; }
    if (av < bv) return -1;
    if (av > bv) return 1;
    return 0;
  });
  return arr;
};

exports.filterObj = (obj, keys) =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)));

exports.setFolderPathToArray = (folderPath) => {
  let array = JSON.parse(localStorage.getItem("folderPath") || "[]");
  if (!array.includes(folderPath.trim())) {
    array.push(folderPath);
    localStorage.setItem("folderPath", JSON.stringify(array));
  }
};

// ---------------------------------------------------------------------------
// Hash generation — verifier mode
// ---------------------------------------------------------------------------

exports.generateHashForVerifier = async (
  rootFolderPath = process.env.ROOT_FOLDER_PATH
) => {
  const arr = [];
  const unreadFiles = [];
  const unreadFolders = [];

  try {
    const oldData = await this.getDataInObjectFormat("documentVerificationData");

    for await (const entry of scanDirectory(rootFolderPath)) {
      // Collect any unreadable folders the scanner found
      if (entry._unreadFolders?.length) {
        unreadFolders.push(...entry._unreadFolders.splice(0));
      }

      let state;
      try {
        state = await fs.promises.stat(entry.filePath);
      } catch (err) {
        unreadFiles.push(entry.filePath);
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: "FILE_STAT_ERROR", errorMessage: err.message });
        continue;
      }

      // Skip unchanged files (same inode + same mtime)
      const cached = oldData?.[state.ino];
      if (cached && isEqual(new Date(cached.state.mtime), new Date(state.mtime))) {
        continue;
      }

      let hash;
      try {
        hash = await hashFile(entry.filePath);
      } catch (err) {
        unreadFiles.push(entry.filePath);
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: err.code || "FILE_READ_ERROR", errorMessage: err.message });
        continue;
      }

      arr.push({ fileName: entry.name, hash, path: entry.filePath, state, createdAt: new Date() });
    }
  } catch (err) {
    logger.error({ err }, "generateHashForVerifier: unexpected error");
    syncDocToolLogs({
      message: "generateHashForVerifier => unexpected error",
      error_message: err?.message,
      error: err,
    });
  }

  return { data: arr, unreadFiles, unreadFolders };
};

// ---------------------------------------------------------------------------
// Hash generation — publisher mode
// ---------------------------------------------------------------------------

exports.generateHashForPublisher = async (
  rootFolderPath = process.env.ROOT_FOLDER_PATH
) => {
  const arr = [];
  let hasMoreFiles = false;
  let count = 0;

  try {
    const oldData = await this.getDataInObjectFormat();

    for await (const entry of scanDirectory(rootFolderPath)) {
      if (arr.length >= 2000) {
        hasMoreFiles = true;
        break;
      }

      count++;

      let state;
      try {
        state = await fs.promises.stat(entry.filePath);
      } catch (err) {
        logger.warn({ filePath: entry.filePath, err }, "generateHashForPublisher: cannot stat file");
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: "FILE_STAT_ERROR", errorMessage: err.message });
        continue;
      }

      // Skip unchanged files
      const cached = oldData?.[state.ino];
      if (cached && isEqual(new Date(cached.state.mtime), new Date(state.mtime))) {
        continue;
      }

      let hash;
      try {
        hash = await hashFile(entry.filePath);
      } catch (err) {
        logger.warn({ filePath: entry.filePath, err }, "generateHashForPublisher: cannot read file");
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: err.code || "FILE_READ_ERROR", errorMessage: err.message });
        continue;
      }

      arr.push({
        fileName: entry.name,
        hash,
        path: entry.filePath,
        state,
        createdAt: new Date(),
        effective_date: "9999-12-31",
        expiration_date: "9999-12-31",
        organization_id: "",
        location_id: "",
        product_id: "",
        product_batch_id: "",
        organization_name: null,
        location_name: null,
        product_name: null,
        product_batch_name: null,
      });
    }
  } catch (err) {
    logger.error({ err }, "generateHashForPublisher: unexpected error");
    syncDocToolLogs({
      message: "generateHashForPublisher => unexpected error",
      error_message: err?.message,
      error: err,
    });
  }

  return { data: arr, hasMoreFiles, count };
};

// ---------------------------------------------------------------------------
// Single-file hash (used by controllers directly)
// ---------------------------------------------------------------------------

exports.generateHashFromFileName = (filePath = "", file) => {
  const state = fs.statSync(filePath);
  const hash = hashFileSync(filePath);
  return { fileName: file.name, hash, path: filePath, state, createdAt: new Date() };
};

// ---------------------------------------------------------------------------
// Folder overview (used by verifier dashboard)
// ---------------------------------------------------------------------------

exports.getFolderOverview = async (rootFolderPath) => {
  let filesCount = 0;
  let newFilesCount = 0;
  const unreadFiles = [];
  const unreadFolders = [];

  try {
    const oldData = await this.getDataInObjectFormat("documentVerificationData");

    for await (const entry of scanDirectory(rootFolderPath)) {
      if (entry._unreadFolders?.length) {
        unreadFolders.push(...entry._unreadFolders.splice(0));
      }

      filesCount++;

      let state;
      try {
        state = await fs.promises.stat(entry.filePath);
      } catch {
        continue;
      }

      const cached = oldData?.[state.ino];
      if (!cached || !isEqual(new Date(cached.state.mtime), new Date(state.mtime))) {
        newFilesCount++;
      }
    }
  } catch (err) {
    logger.error({ err }, "getFolderOverview: unexpected error");
  }

  return { errorMsg: "", filesCount, newFilesCount, unreadFiles, unreadFolders };
};

// ---------------------------------------------------------------------------
// Sync orchestration
// ---------------------------------------------------------------------------

// Walk the directory ONCE and yield batches of uncached files with their
// hashes computed.  Using async stat (fs.promises.stat) instead of the
// synchronous fs.statSync keeps the event loop free for HTTP requests
// throughout the entire scan — critical for large folders like 254 k files.
async function* streamHashBatchesForPublisher(rootFolderPath, oldData, batchSize) {
  const batch = [];
  try {
    for await (const entry of scanDirectory(rootFolderPath)) {
      let state;
      try {
        state = await fs.promises.stat(entry.filePath);
      } catch (err) {
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: "FILE_STAT_ERROR", errorMessage: err.message });
        continue;
      }

      // Skip files unchanged since the last successful sync
      const cached = oldData?.[state.ino];
      if (cached && isEqual(new Date(cached.state.mtime), new Date(state.mtime))) {
        continue;
      }

      let hash;
      try {
        hash = await hashFile(entry.filePath);
      } catch (err) {
        logFailure({ path: entry.filePath, fileName: entry.name, errorCode: err.code || "FILE_READ_ERROR", errorMessage: err.message });
        continue;
      }

      batch.push({
        fileName: entry.name, hash, path: entry.filePath, state, createdAt: new Date(),
        effective_date: "9999-12-31", expiration_date: "9999-12-31",
        organization_id: "", location_id: "", product_id: "", product_batch_id: "",
        organization_name: null, location_name: null, product_name: null, product_batch_name: null,
      });

      if (batch.length >= batchSize) {
        yield batch.splice(0); // yield snapshot, reset batch in-place
      }
    }
  } catch (err) {
    logger.error({ err }, "streamHashBatchesForPublisher: unexpected error");
    syncDocToolLogs({ message: "streamHashBatchesForPublisher => unexpected error", error_message: err?.message, error: err });
  }
  if (batch.length > 0) yield batch.splice(0);
}

exports.getSyncData = async (initialSyncedData = null) => {
  try {
    global.isGetSyncDataProcessStart = true;

    // ── Load cached data ─────────────────────────────────────────────────────
    // getDataInObjectFormat gives us inode → record for the scan skip-check;
    // derive the array form from it to avoid two SQLite reads.
    const oldDataByInode = await this.getDataInObjectFormat();
    let syncedData = initialSyncedData ?? Object.values(oldDataByInode);
    const syncedHashes = new Set(syncedData.map((item) => item?.hash));

    // ── Subscription check ───────────────────────────────────────────────────
    const subscriptionData =
      global.subscriptionDetail?.find((item) => item?.subscription_type === "publisher") || null;

    if (!subscriptionData || !Object.keys(subscriptionData).length) {
      global.isGetSyncDataProcessStart = false;
      logger.warn("getSyncData: publisher subscription not found");
      syncDocToolLogs({ message: "getSyncData => Publisher subscription not found.", error_message: "Publisher subscription not found.", error: null });
      return;
    }

    const ignoreThreshold = subscriptionData?.organization?.ignore_threshold;
    const hashLimit = parseInt(subscriptionData?.num_monthly_hashes || "0");

    if (!ignoreThreshold && !hashLimit) {
      global.isGetSyncDataProcessStart = false;
      logger.warn("getSyncData: invalid subscription information");
      syncDocToolLogs({ message: "getSyncData => Invalid subscription information.", error_message: "Invalid subscription information.", error: null });
      return;
    }

    // ── Detect deleted files once, upfront ───────────────────────────────────
    const deletedHashList = syncedData
      .filter((item) => item?.hash && item?.path && !fs.existsSync(item.path))
      .map((item) => item.hash);
    const deletedHashSet = new Set(deletedHashList);
    let newData = syncedData.filter((item) => !deletedHashSet.has(item?.hash));
    let deletionSent = false;

    // Helper: read the latest monthly count after each successful sync updates it
    const getTodayCount = () =>
      parseInt(
        (global.subscriptionDetail?.find((i) => i?.subscription_type === "publisher") || {})
          ?.current_num_monthly_hashes || "0"
      );

    // ── Stream through directory once, syncing in 2000-file batches ──────────
    for await (const batch of streamHashBatchesForPublisher(
      process.env.ROOT_FOLDER_PATH,
      oldDataByInode,
      2000
    )) {
      const todayHashLimit = getTodayCount();

      // Per-batch quota check (global subscription state is updated after each sync)
      if (!ignoreThreshold && hashLimit && hashLimit <= todayHashLimit) {
        logger.warn("getSyncData: monthly hash limit exceeded");
        syncDocToolLogs({ message: "getSyncData => Monthly document upload limit exceeded.", error_message: "Monthly document upload limit exceeded.", error: null });
        break;
      }

      let hashList = batch
        .filter((item) => !syncedHashes.has(item.hash))
        .map((item) => item.hash);

      if (!ignoreThreshold && hashLimit) {
        if (todayHashLimit + hashList.length > hashLimit) {
          hashList = hashList.slice(0, hashLimit - todayHashLimit);
        }
      }

      // Send deletions alongside the first batch so they aren't dropped if
      // no new files are found later.
      const deletionsToSend = deletionSent ? [] : deletedHashList;
      let syncStatus = null;

      if (hashList.length || deletionsToSend.length) {
        syncStatus = await syncHash({
          deletedHashList: deletionsToSend,
          hashList,
          hashCount: todayHashLimit + hashList.length,
          organization_id: subscriptionData?.organization?.id || null,
        });
        deletionSent = true;

        if (syncStatus === "1") {
          const now = new Date().toISOString();
          const updateData = batch.filter((d) => !syncedHashes.has(d.hash));
          newData = newData.concat(updateData);
          this.setData(newData);

          for (const item of batch) {
            if (hashList.includes(item.hash)) {
              logger.info({ fileName: item.fileName }, "hash generated and synced");
              logSuccess({ path: item.path, fileName: item.fileName, hash: item.hash, processedAt: now });
              syncedHashes.add(item.hash);
            }
          }

          global.subscriptionDetail = global.subscriptionDetail?.map((item) =>
            item?.subscription_type === "publisher"
              ? { ...item, current_num_monthly_hashes: String(todayHashLimit + hashList.length) }
              : item
          );
        } else if (syncStatus === "0" && hashList.length) {
          const now = new Date().toISOString();
          for (const item of batch) {
            if (hashList.includes(item.hash)) {
              logFailure({ path: item.path, fileName: item.fileName, hash: item.hash, errorCode: "SYNC_API_ERROR", errorMessage: "Blockchain API call failed", processedAt: now });
            }
          }
          break; // stop streaming on API failure
        }
      }

      // Log 'cached' for files whose hash is already in the backend (synced
      // previously or duplicated under a different path in this run).
      // 'cached' clears stale failure entries from the Failed Files list without
      // inflating the Documents Processed success count.
      if (syncStatus !== "0") {
        const alreadyProtected = batch.filter(
          (d) => syncedHashes.has(d.hash) && !deletedHashSet.has(d.hash)
        );
        if (alreadyProtected.length > 0) {
          const now = new Date().toISOString();
          for (const item of alreadyProtected) {
            logCached({ path: item.path, fileName: item.fileName, hash: item.hash, processedAt: now });
          }
          // Include alreadyProtected in newData so subsequent batches' setData()
          // calls don't overwrite them out of the SQLite inode cache.  Without
          // this, the cache misses on every restart and re-hashes the full folder.
          newData = newData.concat(alreadyProtected);
          this.setData(newData);
        }
      }

      publisherScriptIsRunningOrNot({
        is_running: true,
        todayHashLimit,
        syncedData: newData.length,
        hashList: hashList.length,
        newData: newData.length,
        deletedHashList: deletionsToSend.length,
        latestData: batch.length,
        lastSyncedFile: batch?.[batch.length - 1]?.fileName,
        count: batch.length,
      });

      localStorage.setItem("lastSyncedFile", batch?.[batch.length - 1]?.fileName ?? "");
    }

    // ── Send deletions if no new-file batches were produced ──────────────────
    if (!deletionSent && deletedHashList.length) {
      await syncHash({
        deletedHashList,
        hashList: [],
        hashCount: getTodayCount(),
        organization_id: subscriptionData?.organization?.id || null,
      });
    }

    publisherScriptIsRunningOrNot({ is_running: false, todayHashLimit: getTodayCount() });
    localStorage.removeItem("lastSyncedFile");
    global.isGetSyncDataProcessStart = false;
    localStorage.setItem("staticData", JSON.stringify({ lastSyncedDate: new Date() }));
  } catch (err) {
    global.isGetSyncDataProcessStart = false;
    logger.error({ err }, "getSyncData: unexpected error");
    syncDocToolLogs({ message: "getSyncData => unexpected error", error_message: err?.message, error: err });
  }
};

// ---------------------------------------------------------------------------
// Watcher debounce / interval
// ---------------------------------------------------------------------------

exports.setDocumentSyncTimeout = () => {
  if (global.documentSyncTimeout) {
    clearTimeout(global.documentSyncTimeout);
    if (global.documentSyncInterval) clearInterval(global.documentSyncInterval);
  }
  global.documentSyncTimeout = setTimeout(async () => {
    if (!global.isGetSyncDataProcessStart) this.getSyncData();
    this.setDocumentSyncInterval();
  }, 6 * 1000); // 6 seconds debounce
};

// Checks whether previously-failed files are now readable (e.g. after OneDrive
// hydrates a placeholder) and triggers a sync if any have become accessible.
// Needed because OneDrive's Cloud Files API does not emit standard file-system
// change events that chokidar can detect during hydration.
exports.retryAccessibleFailedFiles = async () => {
  try {
    const failed = getFailedFiles();
    if (!failed.length) return;

    const nowAccessible = failed.filter(({ file_path }) => {
      try {
        const stat = fs.statSync(file_path);
        if (stat.size === 0) return true;
        const fd = fs.openSync(file_path, "r");
        const buf = Buffer.alloc(1);
        fs.readSync(fd, buf, 0, 1, 0);
        fs.closeSync(fd);
        return true;
      } catch (_) {
        return false;
      }
    });

    if (nowAccessible.length > 0) {
      logger.info(`retryAccessibleFailedFiles: ${nowAccessible.length} previously-failed file(s) now accessible — triggering sync`);
      if (!global.isGetSyncDataProcessStart) {
        this.getSyncData();
      }
    }
  } catch (err) {
    logger.warn({ err }, "retryAccessibleFailedFiles error");
  }
};

exports.setDocumentSyncInterval = () => {
  if (global.documentSyncInterval) clearInterval(global.documentSyncInterval);
  const INTERVAL_MS = 5 * 60 * 1000;
  global.nextScheduledSync = new Date(Date.now() + INTERVAL_MS);
  global.documentSyncInterval = setInterval(async () => {
    // Update next-run timestamp at the start of each tick so status reflects the upcoming fire
    global.nextScheduledSync = new Date(Date.now() + INTERVAL_MS);
    if (global.serviceEnabled === false) return;
    if (!global.isGetSyncDataProcessStart) {
      const subscriptionInfo = await getSubscriptionDetail();
      global.subscriptionDetail = subscriptionInfo?.data;
      this.getSyncData();
    }
    publisherScriptIsRunningOrNot({
      is_running: global.isGetSyncDataProcessStart,
      doc_tool_version: packageJson.version,
    });
    // Retry failed files that may now be accessible (e.g. OneDrive hydration)
    await this.retryAccessibleFailedFiles();
  }, INTERVAL_MS); // 5-minute fallback heartbeat
};

// ---------------------------------------------------------------------------
// Service lifecycle control
// ---------------------------------------------------------------------------

exports.stopService = () => {
  global.serviceEnabled = false;
  if (global.documentSyncInterval) {
    clearInterval(global.documentSyncInterval);
    global.documentSyncInterval = null;
  }
  if (global.documentSyncTimeout) {
    clearTimeout(global.documentSyncTimeout);
    global.documentSyncTimeout = null;
  }
  // Record the time the service went offline so alert rules can measure duration
  try {
    global.localStorage.setItem("service_offline_since", new Date().toISOString());
  } catch (_) {}
  logger.info("Hashing service stopped");
};

exports.startService = () => {
  global.serviceEnabled = true;
  // Clear the offline timestamp so alert cooldowns reset correctly
  try {
    global.localStorage.removeItem("service_offline_since");
  } catch (_) {}
  this.setDocumentSyncInterval();
  if (!global.isGetSyncDataProcessStart) {
    this.getSyncData();
  }
  logger.info("Hashing service started");
};

exports.restartService = () => {
  this.stopService();
  // Brief pause so any in-flight sync can record its final state
  setTimeout(() => this.startService(), 500);
  logger.info("Hashing service restarting");
};
