const router = require("express").Router();
const ctrl = require("../controllers/support");

router.get("/diagnostics", ctrl.getDiagnostics);
router.post("/send", ctrl.sendDiagnostics);

module.exports = router;
