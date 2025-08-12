import * as mediaService from "../services/mediaService.js";
import path from "path";
import Media from "../models/media.model.js";
import { Notification } from "../models/notification.model.js";
import {User} from "../models/user.model.js"

const uploadMedia = async (req, res) => {
  try {
    if (!req.files || !req.files.file || !req.files.file[0]) {
      return res.status(400).json({ message: "No file uploaded." });
    }

    const file = req.files.file[0];
    const fileSizeInBytes = file.size;
    const fileName = `${Date.now()}-${file.originalname}`;
    const mimeType = file.mimetype;
    const fileExtension = path.extname(file.originalname).toLowerCase();
    let folderPath;

    const { title, description } = req.body;
    const thumbnail = req.files?.thumbnail?.[0];

    const MAX_PDF_SIZE = 1024 * 1024 * 1024; // ✅ 1 GB
    const MAX_VIDEO_SIZE = 1024 * 1024 * 1024; // ✅ 1 GB

    if (mimeType === "application/pdf" && fileExtension === ".pdf") {
      if (fileSizeInBytes > MAX_PDF_SIZE) {
        return res.status(400).json({
          message: `PDF exceeds 1 GB. Size: ${(fileSizeInBytes / (1024 * 1024)).toFixed(2)} MB.`,
        });
      }
      folderPath = "pdfs/";

      if (thumbnail) {
        return res.status(400).json({
          message: "Thumbnails are only allowed for video files.",
        });
      }

    } else if (mimeType.startsWith("video/")) {
      const allowedVideoExtensions = [".mp4", ".mov"];
      const allowedVideoMimeTypes = ["video/mp4", "video/quicktime"];

      if (
        !allowedVideoExtensions.includes(fileExtension) ||
        !allowedVideoMimeTypes.includes(mimeType)
      ) {
        return res.status(400).json({
          message: "Unsupported video format. Only .mp4 and .mov are allowed.",
        });
      }

      if (fileSizeInBytes > MAX_VIDEO_SIZE) {
        return res.status(400).json({
          message: `Video exceeds 1 GB. Size: ${(fileSizeInBytes / (1024 * 1024)).toFixed(2)} MB.`,
        });
      }

      const category = req.query.category || "tutorial-videos";
      if (!["recordings", "tutorial-videos"].includes(category)) {
        return res.status(400).json({
          message: 'Invalid category. Use "recordings" or "tutorial-videos".',
        });
      }
      folderPath = `${category}/`;

    } else {
      return res.status(400).json({
        message: "Only PDFs (.pdf) and videos (.mp4, .mov) are allowed.",
      });
    }

    // ✅ Upload file to S3
    const result = await mediaService.uploadToS3(file, fileName, folderPath);

    // ✅ Upload thumbnail if video
    let thumbnailUrl = null;
    if (thumbnail && mimeType.startsWith("video/")) {
      const allowedThumbnailTypes = ["image/jpeg", "image/png", "image/webp"];
      if (!allowedThumbnailTypes.includes(thumbnail.mimetype)) {
        return res.status(400).json({
          message: "Thumbnail must be JPEG, PNG, or WebP.",
        });
      }

      const thumbnailFileName = `thumbnail-${Date.now()}-${thumbnail.originalname}`;
      const thumbResult = await mediaService.uploadToS3(
        thumbnail,
        thumbnailFileName,
        "thumbnails/"
      );
      thumbnailUrl = thumbResult.Location;
    }

    // ✅ Save media to DB
    const mediaData = {
      url: result.Location,
      fileName,
      mimeType,
      fileExtension,
      folder: folderPath,
      sizeInBytes: fileSizeInBytes,
      uploadDate: new Date(),
      title: title || file.originalname,
      description: description || undefined,
      thumbnailUrl,
    };

    const media = new Media(mediaData);
    await media.save();

    // ✅ Send Notification to All Users
    const allUsers = await User.find({}, "_id");

    const notifications = allUsers.map((user) => ({
      userId: user._id,
      messageTitle: "New Knowledge Hub Content",
      messageBody: `${mediaData.title} has just been uploaded to the Knowledge Hub. Check it out!`,
      type: "other",
      action: "info",
      metadata: {
        mediaId: media._id,
        mediaType: mimeType.startsWith("video/") ? "video" : "pdf",
      },
    }));

    await Notification.insertMany(notifications);

    // ✅ Respond
    res.status(200).json({
      message: `${folderPath === "pdfs/" ? "PDF" : "Video"} uploaded successfully`,
      data: mediaData,
    });

  } catch (error) {
    console.error("Upload error:", error);
    res.status(500).json({
      message: "Server error while uploading the file.",
      error: error.message,
    });
  }
};


const deleteMedia = async (req, res) => {
  try {
    const { mediaId } = req.params;
    const user = req.user;

    // Log user object
  

    // Check if user is admin
   if (!user || user.role !== "admin") {
  return res.status(403).json({ message: "Only admins can delete media." });
}


    if (!mediaId) {
      console.warn("Missing mediaId in request.");
      return res.status(400).json({ message: "mediaId is required." });
    }

    const media = await Media.findById(mediaId);
    if (!media) {
      console.warn(`Media not found for ID: ${mediaId}`);
      return res.status(404).json({ message: "Media not found." });
    }

    console.log("Deleting media:", {
      mediaId,
      fileName: media.fileName,
      folder: media.folder,
    });

    // Delete from S3
    await mediaService.deleteFromS3(media.fileName, media.folder);

    if (media.thumbnailUrl) {
      const thumbnailKey = media.thumbnailUrl.split('/').pop();
      if (thumbnailKey) {
        console.log(`Deleting thumbnail from S3: thumbnails/${thumbnailKey}`);
        await mediaService.deleteFromS3(thumbnailKey, "thumbnails/");
      }
    }

    await Media.findByIdAndDelete(mediaId);

    console.log(`Media deleted successfully. ID: ${mediaId}`);
    res.status(200).json({ message: "Media deleted successfully." });
  } catch (error) {
    console.error("Delete error:", {
      message: error.message,
      stack: error.stack,
      mediaId: req.params.mediaId,
      user: req.user ? req.user._id : 'undefined',
    });
    res.status(500).json({
      message: "Server error while deleting media.",
      error: error.message,
    });
  }
};



const editMedia = async (req, res) => {
  try {
    const { mediaId } = req.params;
    const { title, description, category } = req.body; // Include description
    const thumbnail = req.files?.thumbnail?.[0];
    const userId = req.user._id; // Assuming verifyJWT sets req.user

    if (!mediaId) {
      return res.status(400).json({ message: "mediaId is required." });
    }

    const validCategories = ["pdfs", "tutorial-videos", "recordings"];
    if (category && !validCategories.includes(category)) {
      return res.status(400).json({
        message: 'Invalid category. Use "pdfs", "tutorial-videos", or "recordings".',
      });
    }

    const media = await Media.findById(mediaId);
    if (!media) {
      return res.status(404).json({ message: "Media not found." });
    }

    // Optional: Add permission check
    // if (media.uploaderId.toString() !== userId.toString()) {
    //   return res.status(403).json({ message: "Unauthorized to edit this media." });
    // }

    const updateData = {};
    if (title) updateData.title = title;
    if (description !== undefined) updateData.description = description; // Allow empty string or null
    if (category) updateData.folder = `${category}/`;

    let thumbnailUrl = media.thumbnailUrl;
    if (thumbnail && media.mimeType.startsWith("video/")) {
      const allowedThumbnailTypes = ["image/jpeg", "image/png", "image/webp"];
      if (!allowedThumbnailTypes.includes(thumbnail.mimetype)) {
        return res.status(400).json({
          message: "Thumbnail must be a JPEG, PNG, or WebP image.",
        });
      }
      const thumbnailFileName = `thumbnail-${Date.now()}-${thumbnail.originalname}`;
      const thumbResult = await mediaService.uploadToS3(thumbnail, thumbnailFileName, "thumbnails/");
      thumbnailUrl = thumbResult.Location;

      // Delete old thumbnail from S3 if it exists
      if (media.thumbnailUrl) {
        const oldThumbnailKey = media.thumbnailUrl.split('/').pop();
        await mediaService.deleteFromS3(oldThumbnailKey, "thumbnails/");
      }
    } else if (thumbnail && !media.mimeType.startsWith("video/")) {
      return res.status(400).json({
        message: "Thumbnails are only allowed for video files.",
      });
    }

    if (thumbnailUrl !== media.thumbnailUrl) updateData.thumbnailUrl = thumbnailUrl;

    const updatedMedia = await Media.findByIdAndUpdate(
      mediaId,
      { $set: updateData },
      { new: true }
    );

    res.status(200).json({
      message: "Media updated successfully.",
      data: updatedMedia,
    });
  } catch (error) {
    console.error("Edit error:", error);
    res.status(500).json({
      message: "Server error while updating media.",
      error: error.message,
    });
  }
};

const getAllMedia = async (req, res) => {
  try {
    const mediaFiles = await Media.find().sort({ uploadDate: -1 });
    if (!mediaFiles || mediaFiles.length === 0) {
      return res.status(404).json({ message: "No media files found in the database." });
    }
    res.status(200).json({
      message: "Media files retrieved successfully.",
      data: mediaFiles,
    });
  } catch (error) {
    console.error("Error retrieving media files:", error);
    res.status(500).json({
      message: "Server error while retrieving media files.",
      error: error.message,
    });
  }
};

const getMediaByCategory = async (req, res) => {
  try {
    const { category } = req.params;
    const validCategories = ["pdfs", "tutorial-videos", "recordings"];
    if (!validCategories.includes(category)) {
      return res.status(400).json({
        message: 'Invalid category. Use "pdfs", "tutorial-videos", or "recordings".',
      });
    }
    const mediaFiles = await Media.find({ folder: `${category}/` }).sort({ uploadDate: -1 });
    if (!mediaFiles || mediaFiles.length === 0) {
      return res.status(404).json({
        message: `No media files found for category "${category}".`,
      });
    }
    res.status(200).json({
      message: `Media files for category "${category}" retrieved successfully.`,
      data: mediaFiles,
    });
  } catch (error) {
    console.error("Error retrieving media files by category:", error);
    res.status(500).json({
      message: "Server error while retrieving media files by category.",
      error: error.message,
    });
  }
};

const saveMedia = async (req, res) => {
  try {
    const { mediaId, category } = req.body;
    const userId = req.user._id;
    if (!mediaId || !category) {
      return res.status(400).json({ message: "mediaId and category are required." });
    }
    const validCategories = ["recordings", "tutorials", "pdfs"];
    if (!validCategories.includes(category)) {
      return res.status(400).json({
        message: 'Invalid category. Use "recordings", "tutorials", or "pdfs".',
      });
    }
    const media = await Media.findById(mediaId);
    if (!media) {
      return res.status(404).json({ message: "Media not found." });
    }
    const isAlreadySaved = media.savedBy.some(
      (save) => save.userId.toString() === userId.toString() && save.category === category
    );
    if (isAlreadySaved) {
      return res.status(400).json({ message: "Media already saved in this category." });
    }
    media.savedBy.push({ userId, category });
    await media.save();
    res.status(200).json({ message: "Media saved successfully.", data: media });
  } catch (error) {
    console.error("Error saving media:", error);
    res.status(500).json({
      message: "Server error while saving media.",
      error: error.message,
    });
  }
};

const getSavedMedia = async (req, res) => {
  try {
    const userId = req.user._id;
    const mediaFiles = await Media.find({ "savedBy.userId": userId }).sort({ "savedBy.savedDate": -1 });
    if (!mediaFiles || mediaFiles.length === 0) {
      return res.status(404).json({ message: "No saved media found." });
    }
    res.status(200).json({
      message: "Saved media retrieved successfully.",
      data: mediaFiles,
    });
  } catch (error) {
    console.error("Error retrieving saved media:", error);
    res.status(500).json({
      message: "Server error while retrieving saved media.",
      error: error.message,
    });
  }
};

export { uploadMedia, getAllMedia, getMediaByCategory, saveMedia, getSavedMedia, deleteMedia, editMedia };