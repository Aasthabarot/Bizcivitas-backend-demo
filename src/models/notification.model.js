// models/notification.model.js
import mongoose, { Schema } from "mongoose";

const notificationSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    messageTitle: {
      type: String,
      required: true,
    },
    messageBody: {
      type: String,
      required: true,
    },
    isUnread: {
      type: Boolean,
      default: true,
    },
   type: {
  type: String,
  enum: ["connection", "message", "event", "other", "meetup", "chat", "meeting", "user",  "membership","upgrade"],
  required: true,
},
action: {
  type: String,
  enum: ["accept", "reject", "reminder", "info", "alert", "update", "upgrade","renew"],
  default: null,
},

    metadata: {
      type: Schema.Types.Mixed, // allows flexibility: you can store { userId, eventId, etc. }
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

export const Notification = mongoose.model("Notification", notificationSchema);
