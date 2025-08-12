
import mongoose from "mongoose";
import { Report } from "../models/report.model.js";
import { Post } from "../models/post.model.js";

class ReportController {
  // POST /report - Create a new report (post or comment)
static async createReport(req, res) {
  try {
    const { postId, commentId, reason } = req.body;
    const reporterId = req.user.id;

    if (!reason || (!postId && !commentId)) {
      return res.status(400).json({ error: "Reason and either postId or commentId are required" });
    }

    // Validate IDs
    if (postId && !mongoose.Types.ObjectId.isValid(postId)) {
      return res.status(400).json({ error: "Invalid postId format" });
    }
    if (commentId && !mongoose.Types.ObjectId.isValid(commentId)) {
      return res.status(400).json({ error: "Invalid commentId format" });
    }

    // ✅ Check for duplicate report explicitly
    const existingReport = await Report.findOne({
      reporterId,
      ...(commentId
        ? { commentId }
        : { postId, commentId: { $exists: false } }) // important to distinguish
    });

    if (existingReport) {
      return res.status(400).json({ error: "You have already reported this item" });
    }

    // ✅ Hide post or comment for user
    if (postId && !commentId) {
      const post = await Post.findById(postId);
      if (!post) throw new Error("Post not found");

      post.hiddenForUsers = post.hiddenForUsers || [];
      if (!post.hiddenForUsers.includes(reporterId)) {
        post.hiddenForUsers.push(reporterId);
        await post.save();
      }
    } else if (commentId) {
      const post = await Post.findOne({ "comments._id": commentId });
      if (!post) throw new Error("Post with comment not found");

      const comment = post.comments.id(commentId);
      if (!comment) throw new Error("Comment not found");

      comment.hiddenForUsers = comment.hiddenForUsers || [];
      if (!comment.hiddenForUsers.includes(reporterId)) {
        comment.hiddenForUsers.push(reporterId);
        await post.save(); // Save updated post with hidden comment
      }
    }

    // ✅ Now safely create report
    const report = await Report.create({ postId, commentId, reporterId, reason });

    return res.status(201).json({ message: "Report created successfully", report });
  } catch (error) {
    console.error("❌ Error in createReport:", error);

    if (error.code === 11000) {
      return res.status(400).json({ error: "You have already reported this item" });
    }

    return res.status(500).json({ error: `Failed to create report: ${error.message}` });
  }
}




  // GET /report/check?postId=...&commentId=...
  static async checkReported(req, res) {
    try {
      const { postId, commentId } = req.query;
      const userId = req.user?.id;

      if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
        return res.status(200).json({ isReported: false });
      }

      const query = {
        reporterId: userId,
        ...(postId && { postId }),
        ...(commentId && { commentId }),
      };

      const report = await Report.findOne(query);
      return res.status(200).json({ isReported: !!report });
    } catch (error) {
      console.error("Error in checkReported:", error);
      return res.status(500).json({ error: `Failed to check report: ${error.message}` });
    }
  }

  // GET /admin/reports - Modified to fetch all reports (pending, reviewed, resolved)
 static async getReports(req, res) {
  try {
    const reports = await Report.find()
      .populate("postId", "title description")
      .populate("reporterId", "username")
      .sort({ createdAt: -1 })
      .lean(); // ok to lean here, we just need to fetch post/comment data below

    const formatted = await Promise.all(
      reports.map(async (r) => {
        let commentData = null;

        if (r.commentId && r.postId) {
          // ✅ Fetch full post document WITHOUT .lean() so .comments.id() works
          const postDoc = await Post.findById(r.postId); // remove `.lean()` here
          if (postDoc) {
            const comment = postDoc.comments.id(r.commentId); // now this works
            if (comment) {
              commentData = {
                _id: comment._id,
                content: comment.content,
                mediaUrl: comment.mediaUrl,
                userId: comment.userId,
                createdAt: comment.createdAt,
                isHidden: comment.isHidden || false,
                hiddenForUsers: comment.hiddenForUsers || [],
              };
            }
          }
        }

        return {
          ...r,
          type: r.commentId ? "comment" : "post",
          comment: commentData,
        };
      })
    );

    return res.status(200).json(formatted);
  } catch (error) {
    console.error("Error in getReports:", error);
    return res.status(500).json({ error: `Failed to fetch reports: ${error.message}` });
  }
}


  // PUT /admin/reports/:reportId
static async updateReport(req, res) {
  try {
    const { reportId } = req.params;
    const { status, adminAction } = req.body;

    if (!mongoose.Types.ObjectId.isValid(reportId)) {
      return res.status(400).json({ error: "Invalid reportId format" });
    }

    if (!status || !["pending", "reviewed", "resolved"].includes(status)) {
      return res.status(400).json({ error: "Invalid status value" });
    }

    const report = await Report.findByIdAndUpdate(
      reportId,
      { status, adminAction },
      { new: true, runValidators: true }
    );

    if (!report) return res.status(404).json({ error: "Report not found" });

    const isComment = !!report.commentId;

    if (status === "resolved") {
      if (adminAction === "hide") {
        if (!isComment) {
          // Hide post for all
          await Post.findByIdAndUpdate(report.postId, { isHidden: true });
          console.log(`Post ${report.postId} hidden globally`);
        } else {
          // Hide comment for all
          await Post.updateOne(
            { _id: report.postId, "comments._id": report.commentId },
            { $set: { "comments.$.isHidden": true } }
          );
          console.log(`Comment ${report.commentId} hidden globally`);
        }
      } else if (adminAction === "unhide") {
        if (!isComment) {
          // Unhide post globally
          await Post.findByIdAndUpdate(report.postId, { isHidden: false });
          console.log(`Post ${report.postId} unhidden globally`);
        } else {
          // Unhide comment globally
          await Post.updateOne(
            { _id: report.postId, "comments._id": report.commentId },
            { $set: { "comments.$.isHidden": false } }
          );
          console.log(`Comment ${report.commentId} unhidden globally`);
        }

        // Keep hiddenForUsers untouched (reporter still won't see it)
      }
    }

    return res.status(200).json({ message: "Report updated successfully", report });
  } catch (error) {
    console.error("Error in updateReport:", error);
    return res.status(400).json({ error: `Failed to update report: ${error.message}` });
  }
}


}

export default ReportController;