import mongoose, { Schema } from "mongoose";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

// Allowed values for role and gender, assumed imported
import { roles, genders } from "../constants.js";

// -------------------------------
// USER SCHEMA
// -------------------------------
const userSchema = new Schema(
  {
    // Avatar image (default profile picture)
    avatar: {
      type: String,
      required: true,
      default: "https://icon-library.com/images/anonymous-avatar-icon/anonymous-avatar-icon-25.jpg",
    },

    // User role
    role: {
      type: String,
      enum: roles,
      required: true,
      default: "user",
      trim: true,
    },

    // Name fields
    fname: { type: String, required: true, trim: true },
    lname: { type: String, trim: true },

    // Unique email address
    email: {
      type: String,
      required: true,
      lowercase: true,
      unique: true,
      trim: true,
    },

    // ✅ OPTIONAL Mobile number that must be unique if provided
  mobile: {
  type: Number,
  required: false,
  default: undefined, // avoid using null
  validate: {
    validator: function (v) {
      return v === undefined || v === null || (typeof v === "number" && v > 0);
    },
    message: "Mobile number must be a valid number if provided",
  },
},



    // Location fields
    region: { type: String, trim: true },
    country: { type: String, trim: true },
    state: { type: String, trim: true },
    city: { type: String, trim: true },

    // Verification and credentials
    isEmailVerified: { type: Boolean, required: true, default: false },
    username: {
      type: String,
      lowercase: true,
      trim: true,
      index: true,
      unique: true,
    },

    // Optional gender and referral
    gender: { type: String, enum: genders, trim: true },
    referBy: { type: Schema.Types.ObjectId, ref: "User" },

    // Password is hashed before save (see pre hook below)
    password: { type: String },

    // Optional business info
    business: { type: String, trim: true, default: "" },
    businessSubcategory: { type: String, trim: true, default: "" },

    // Relations
    profile: { type: Schema.Types.ObjectId, ref: "Profile" },
    community: { type: Schema.Types.ObjectId, ref: "Community", index: true },
    connections: [{ type: Schema.Types.ObjectId, ref: "Connection" }],
    paymentVerification: [{ type: Schema.Types.ObjectId, ref: "Payment" }],

    // Account & membership
    renewalDate: { type: Date, default: Date.now },
    credentialSentAt: { type: Date },
    membershipStatus: { type: Boolean, required: true, default: false },
    isActive: { type: Boolean, required: true, default: false },
    isLogin: { type: Number, required: true, default: 0 },
    lastSeen: { type: Date },
    refreshToken: { type: String },

    // Membership type with dynamic icon (via virtual getter)
    membershipType: {
      type: String,
      enum: [
        "Core Membership",
        "Flagship Membership",
        "Industria Membership",
        "Digital Membership",
        "Digital Membership Trial",
      ],
      required: true,
      trim: true,
    },
    membershipIcon: {
      type: String,
      get: function () {
        const baseUrl = "https://backend.bizcivitas.com/api/v1/image/user";
        const iconMap = {
          "Core Membership": `${baseUrl}/core-Membership.png`,
          "Flagship Membership": `${baseUrl}/Flagship-Membership.png`,
          "Industria Membership": `${baseUrl}/Industria-Membership.png`,
          "Digital Membership": `${baseUrl}/Digital-Membership.png`,
          "Digital Membership Trial": `${baseUrl}/Digital-Membership.png`,
        };
        return iconMap[this.membershipType] || `${baseUrl}/default.png`;
      },
    },

    // Admin controls
    isApproved: { type: Boolean, default: false },
    approvedBy: { type: Schema.Types.ObjectId, ref: "User" },
    approvedAt: { type: Date },
    onboardingComplete: { type: Boolean, default: false },

    // FCM (Firebase Cloud Messaging) tokens
    fcmTokens: [{ type: String, default: [] }],

    // Trial tracking
    hasUsedTrial: { type: Boolean, default: false, required: true },
    trialStartDate: { type: Date },
    trialEndDate: { type: Date },
    hasUpgradedFromTrial: { type: Boolean, default: false },

    // Notifications flags
    _notifiedTrialReminder: { type: Boolean, default: false },
    _notifiedRenewalReminder: { type: Boolean, default: false },
    _expiredNotified: { type: Boolean, default: false },
isDeleted: { type: Boolean, default: false },
deletedReason: { type: String, trim: true, default: "" },

    // Upgrade history
    upgradedPlanType: {
      type: String,
      enum: [
        "Core Membership",
        "Flagship Membership",
        "Industria Membership",
        "Digital Membership",
      ],
      trim: true,
    },
    trialUpgradeDate: { type: Date },
    lastUpgradeDate: { type: Date },
  },



  {
    timestamps: true,
    toJSON: { getters: true },
    toObject: { getters: true },
  }
);

// ✅ ENFORCE UNIQUE MOBILE ONLY WHEN MOBILE IS PRESENT
userSchema.index(
  { mobile: 1 },
  {
    unique: true,
    partialFilterExpression: {
      mobile: { $exists: true, $ne: null, $type: "number" }
    },
    name: "mobile_unique_partial"
  }
);


// ------------------------------
// PRE-SAVE HOOK: Hash password
// ------------------------------
userSchema.pre("save", async function (next) {
  if (this.mobile === null || this.mobile === undefined) {
    this.mobile = undefined;
  }

  if (this.password && this.isModified("password")) {
    this.password = await bcrypt.hash(this.password, 10);
  }

  next();
});

// ------------------------------
// INSTANCE METHOD: Verify password
// ------------------------------
userSchema.methods.isPasswordCorrect = async function (password) {
  return bcrypt.compare(password, this.password);
};

// ------------------------------
// INSTANCE METHOD: Generate Access Token
// ------------------------------
userSchema.methods.generateAccessToken = function () {
  return jwt.sign(
    {
      _id: this._id,
      fname: this.fname,
      email: this.email,
    },
    process.env.ACCESS_TOKEN_SECRET,
    {
      expiresIn: process.env.ACCESS_TOKEN_EXPIRY,
    }
  );
};

// ------------------------------
// INSTANCE METHOD: Generate Refresh Token
// ------------------------------
userSchema.methods.generateRefreshToken = function () {
  return jwt.sign(
    {
      _id: this._id,
    },
    process.env.REFRESH_TOKEN_SECRET,
    {
      expiresIn: process.env.REFRESH_TOKEN_EXPIRY,
    }
  );
};

// ------------------------------
// PRE-VALIDATE: Auto-generate a unique username if not provided
// ------------------------------
userSchema.pre("validate", async function (next) {
  if (!this.username && this.fname) {
    let baseUsername;
    let exists = true;

    while (exists) {
      baseUsername =
        this.fname.toLowerCase().replace(/\s+/g, "") + Math.floor(100 + Math.random() * 900);
      exists = await mongoose.models.User.findOne({ username: baseUsername });
    }

    this.username = baseUsername;
  }

  next();
});


userSchema.pre(/^find/, function (next) {
  if (!this.getQuery().includeDeleted) {
    this.where({
      $or: [
        { isDeleted: false },
        { isDeleted: { $exists: false } }
      ]
    });
  } else {
    delete this.getQuery().includeDeleted;
  }
  next();
});




userSchema.set("toJSON", {
  transform: function (doc, ret) {
    if (ret.isDeleted) {
      ret.fname = "Deleted";
      ret.lname = "User";
      ret.username = "deleted_user";
      ret.avatar =
        "https://icon-library.com/images/anonymous-avatar-icon/anonymous-avatar-icon-25.jpg";
      ret.email = null;
      ret.mobile = null;
      ret.deletedReason = ret.deletedReason || "No reason provided";

      // Remove sensitive fields entirely
      delete ret.password;
      delete ret.refreshToken;
    }
    return ret;
  },
});


// Export the modely 
export const User = mongoose.model("User", userSchema);
