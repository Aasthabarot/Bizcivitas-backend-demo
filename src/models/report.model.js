import mongoose from "mongoose";

const reportSchema = new mongoose.Schema({
  postId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Post",
    required: function () {
      return !this.commentId; // postId required if commentId is not set
    },
  },
  commentId: {
    type: mongoose.Schema.Types.ObjectId,
    required: false, // commentId is optional (only set if reporting a comment)
  },
  reporterId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true,
  },
  reason: {
    type: String,
    enum: ["spam", "inappropriate", "hate speech", "misinformation", "other"],
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
  status: {
    type: String,
    enum: ["pending", "reviewed", "resolved"],
    default: "pending",
  },
  adminAction: {
    type: String,
    required: false,
  },
});

// 📅 Virtual field to get human-readable time
reportSchema.virtual("timeAgo").get(function () {
  if (!this.createdAt || isNaN(this.createdAt.getTime())) return "Unknown time";

  const now = new Date();
  const diffMs = now - this.createdAt;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);

  if (diffSec < 60) return "Just now";
  if (diffMin < 60) return `${diffMin} minute${diffMin > 1 ? "s" : ""} ago`;
  if (diffHr < 24) return `${diffHr} hour${diffHr > 1 ? "s" : ""} ago`;
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay} day${diffDay > 1 ? "s" : ""} ago`;

  const day = String(this.createdAt.getDate()).padStart(2, "0");
  const month = String(this.createdAt.getMonth() + 1).padStart(2, "0");
  const year = this.createdAt.getFullYear();
  return `${day}/${month}/${year}`;
});

// Enable virtual fields in JSON & object outputs
reportSchema.set("toJSON", { virtuals: true });
reportSchema.set("toObject", { virtuals: true });

/**
 * 🔒 Indexes to prevent duplicate reports:
 * - One report per post per user
 * - One report per comment per user
 */
reportSchema.index(
  { reporterId: 1, postId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      postId: { $exists: true },
      commentId: { $exists: false }, // commentId not set = it's a post report
    },
  }
);

reportSchema.index(
  { reporterId: 1, commentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      commentId: { $exists: true }, // this applies only for comment reports
    },
  }
);

export const Report = mongoose.model("Report", reportSchema);
