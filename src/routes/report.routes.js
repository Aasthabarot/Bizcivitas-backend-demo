import express from "express";
import ReportController from "../controllers/report.controller.js";
import { verifyJWT, authorizeRoles } from "../middlewares/auth.middleware.js";

const router = express.Router();

/**
 * USER ROUTES
 */

// ✅ Create a report (for post or comment)
router.post("/", verifyJWT, ReportController.createReport);

// ✅ Check if user has reported a post or comment
// Supports: GET /api/v1/report/check?postId=... or ?commentId=...
router.get("/check", verifyJWT, ReportController.checkReported);

/**
 * ADMIN ROUTES
 */

// ✅ Get all pending reports (posts & comments)
router.get("/admin/reports", verifyJWT, authorizeRoles("admin"), ReportController.getReports);

// ✅ Update report status (resolve, dismiss, take action)
router.put("/admin/reports/:reportId", verifyJWT, authorizeRoles("admin"), ReportController.updateReport);

export default router;
