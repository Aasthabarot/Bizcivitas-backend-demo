import express from "express";
import multer from "multer";
import {
  uploadMedia,
  getAllMedia,
  getMediaByCategory,
  saveMedia,
  getSavedMedia,
  deleteMedia, // Add deleteMedia
  editMedia,   // Add editMedia
} from "../controllers/mediaController.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";

const router = express.Router();

// Configure multer for file upload with a size limit of 1 GB (increased to match controller)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 1024 * 1024 * 1024, // 1 GB in bytes
    files: 2, // Allow main file + thumbnail
  },
  fileFilter: (req, file, cb) => {
    if (
      file.fieldname === "file" &&
      !["application/pdf", "video/mp4", "video/quicktime"].includes(
        file.mimetype
      )
    ) {
      return cb(
        new Error("Only PDF and video files are allowed for main upload")
      );
    }

    if (
      file.fieldname === "thumbnail" &&
      !["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)
    ) {
      return cb(
        new Error("Only JPEG, PNG, and WebP images are allowed for thumbnails")
      );
    }

    cb(null, true);
  },
});

// Upload media (requires authentication)
router.post(
  "/upload-media",
  verifyJWT,
  //verifyAdmin, // Only allow admins to upload (commented out as in original)
  (req, res, next) => {
    upload.fields([
      { name: "file", maxCount: 1 },
      { name: "thumbnail", maxCount: 1 },
    ])(req, res, function (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            message:
              "Max file upload size is 1 GB for videos and 20 MB for PDFs.",
          });
        }
        if (err.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({
            message:
              "Unexpected file field. Only 'file' and 'thumbnail' are allowed.",
          });
        }
      } else if (err) {
        return res.status(400).json({
          message: err.message,
        });
      }
      next();
    });
  },
  uploadMedia
);

// Get all media files (requires authentication)
router.get("/media", verifyJWT, getAllMedia);

// Get media files by category (requires authentication)
router.get("/media/:category", verifyJWT, getMediaByCategory);

// Save media (requires authentication)
router.post("/save-media", verifyJWT, saveMedia);

// Get saved media (requires authentication)
router.get("/saved-media", verifyJWT, getSavedMedia);

// Delete media (requires authentication)
router.delete(
  "/media/:mediaId",
  verifyJWT,
  deleteMedia
);

// Edit media (requires authentication, supports optional thumbnail upload)
router.patch(
  "/media/:mediaId",
  verifyJWT,
  (req, res, next) => {
    upload.fields([{ name: "thumbnail", maxCount: 1 }])(req, res, function (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            message: "Thumbnail file size exceeds limit.",
          });
        }
        if (err.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({
            message: "Unexpected file field. Only 'thumbnail' is allowed.",
          });
        }
      } else if (err) {
        return res.status(400).json({
          message: err.message,
        });
      }
      next();
    });
  },
  editMedia
);

export default router;