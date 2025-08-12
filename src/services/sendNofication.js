import admin from "../config/firebaseAdmin.js";
import { Notification } from "../models/notification.model.js";
import { User } from "../models/user.model.js";
import ApiErrors from "../utils/ApiErrors.js";

/**
 * Send a push + in-app notification
 *
 * @param {Object} params
 */
const sendNotification = async ({
  userId,
  messageTitle,
  messageBody,
  type,
  action = null,
  metadata = {},
}) => {
  try {
    console.log("📨 Preparing to send notification...");
    console.log("➡️ Message:", { userId, messageTitle, messageBody, type, action, metadata });

    // In-app notification
    const dbNotification = await Notification.create({
      userId,
      messageTitle,
      messageBody,
      type,
      action,
      metadata,
    });
    console.log("✅ In-app notification stored:", dbNotification._id);

    const user = await User.findById(userId).select("fcmTokens email");
    if (!user || !user.fcmTokens || user.fcmTokens.length === 0) {
      console.log("⚠️ No FCM tokens found for user:", userId);
      return;
    }

    const message = {
      notification: {
        title: messageTitle,
        body: messageBody,
      },
      data: {
        type,
        action: action || "",
        ...Object.fromEntries(
          Object.entries(metadata).map(([k, v]) => [k, String(v)])
        ),
        click_action: "NOTIFICATION_CLICK",
      },
    };

    await Promise.all(
      user.fcmTokens.map((token) =>
        admin
          .messaging()
          .send({ ...message, token })
          .then(() =>
            console.log(`✅ Notification sent to ${user.email || userId} (token: ${token})`)
          )
          .catch((err) =>
            console.error(`❌ Failed to send to ${token}:`, err.message)
          )
      )
    );
  } catch (error) {
    console.error("❌ Error in sendNotification:", error);
    throw new ApiErrors(500, "Failed to send notification");
  }
};

export default sendNotification;
