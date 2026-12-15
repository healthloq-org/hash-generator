import React, { useState } from "react";
import {
  Card, CardContent, Typography, Box, Button, TextField,
  Dialog, DialogTitle, DialogContent, DialogActions,
  Alert, CircularProgress, Collapse, Divider,
} from "@mui/material";
import SupportAgentIcon from "@mui/icons-material/SupportAgent";
import PreviewIcon from "@mui/icons-material/Preview";
import SendIcon from "@mui/icons-material/Send";
import { get, post } from "../../Api";

export default function SupportDiagnostics() {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState(500);
  const [description, setDescription] = useState("");

  const [previewing, setPreviewing] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [previewError, setPreviewError] = useState(null);

  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState(null);

  const handleOpen = () => {
    setOpen(true);
    setPreviewData(null);
    setPreviewError(null);
    setSendResult(null);
  };

  const handleClose = () => {
    if (sending) return;
    setOpen(false);
    setDescription("");
    setLines(500);
    setPreviewData(null);
    setPreviewError(null);
    setSendResult(null);
  };

  const handlePreview = async () => {
    setPreviewing(true);
    setPreviewError(null);
    try {
      const res = await get(`/api/support/diagnostics?lines=${lines}`);
      if (res?.status === "1") {
        setPreviewData(res.data);
      } else {
        setPreviewError(res?.message || "Failed to collect diagnostics");
      }
    } catch (err) {
      setPreviewError(err.message || "Failed to collect diagnostics");
    } finally {
      setPreviewing(false);
    }
  };

  const handleSend = async () => {
    setSending(true);
    setSendResult(null);
    try {
      const res = await post("/api/support/send", {
        lines,
        issue_description: description,
      });
      setSendResult({ success: res?.status === "1", message: res?.message || (res?.status === "1" ? "Sent successfully." : "Send failed.") });
    } catch (err) {
      setSendResult({ success: false, message: err.message || "Send failed." });
    } finally {
      setSending(false);
    }
  };

  const linesValue = Math.max(1, Math.min(5000, parseInt(lines) || 500));

  return (
    <>
      <Card variant="outlined">
        <CardContent>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1 }}>
            <SupportAgentIcon color="primary" />
            <Typography variant="subtitle1" fontWeight={700}>
              Send Diagnostics to Support
            </Typography>
          </Box>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Collect app logs and system stats and send them to the HealthLOQ support team for troubleshooting.
          </Typography>
          <Button
            variant="outlined"
            startIcon={<SupportAgentIcon />}
            onClick={handleOpen}
            size="small"
          >
            Open Support Diagnostics
          </Button>
        </CardContent>
      </Card>

      <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth>
        <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <SupportAgentIcon color="primary" />
          Send Diagnostics to Support
        </DialogTitle>

        <DialogContent dividers>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>

            {/* Log lines setting */}
            <Box>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                Log lines to include
              </Typography>
              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                <TextField
                  type="number"
                  size="small"
                  value={lines}
                  onChange={(e) => setLines(e.target.value)}
                  inputProps={{ min: 1, max: 5000, style: { textAlign: "right", width: 72 } }}
                  sx={{ "& .MuiInputBase-root": { fontSize: "0.875rem" } }}
                />
                <Typography variant="body2" color="text.secondary">lines</Typography>
              </Box>
              <Typography variant="caption" color="text.secondary">
                Number of recent log lines to collect (default 500, max 5000)
              </Typography>
            </Box>

            {/* Issue description */}
            <TextField
              label="Describe the issue (optional)"
              multiline
              rows={4}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe what happened, what you expected, and any steps to reproduce..."
              inputProps={{ maxLength: 2000 }}
              helperText={`${description.length}/2000`}
            />

            {/* Preview button */}
            <Box>
              <Button
                variant="text"
                startIcon={previewing ? <CircularProgress size={16} /> : <PreviewIcon />}
                onClick={handlePreview}
                disabled={previewing || sending}
                size="small"
              >
                {previewing ? "Collecting..." : "Preview diagnostics payload"}
              </Button>
            </Box>

            {/* Preview error */}
            {previewError && (
              <Alert severity="error">{previewError}</Alert>
            )}

            {/* Preview panel */}
            <Collapse in={!!previewData}>
              {previewData && (
                <Box>
                  <Divider sx={{ mb: 1 }} />
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
                    Diagnostics preview (this will be sent to support)
                  </Typography>
                  <Box
                    component="pre"
                    sx={{
                      bgcolor: "#f5f5f5",
                      border: "1px solid #e0e0e0",
                      borderRadius: 1,
                      p: 1.5,
                      fontSize: "0.7rem",
                      overflowY: "auto",
                      maxHeight: 320,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {JSON.stringify(previewData, null, 2)}
                  </Box>
                </Box>
              )}
            </Collapse>

            {/* Send result */}
            {sendResult && (
              <Alert severity={sendResult.success ? "success" : "error"}>
                {sendResult.message}
              </Alert>
            )}
          </Box>
        </DialogContent>

        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={handleClose} disabled={sending}>
            {sendResult?.success ? "Close" : "Cancel"}
          </Button>
          <Button
            variant="contained"
            startIcon={sending ? <CircularProgress size={16} color="inherit" /> : <SendIcon />}
            onClick={handleSend}
            disabled={sending || !!sendResult?.success}
          >
            {sending ? "Sending..." : "Send to Support"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
