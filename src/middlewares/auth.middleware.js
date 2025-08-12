import { User } from "../models/user.model.js";
import ApiErrors from "../utils/ApiErrors.js";
import asyncHandler from "../utils/asyncHandler.js";
import jwt from "jsonwebtoken";

export const verifyJWT = asyncHandler(async (req, _, next) => {
  try {
    const token =
      req.cookies?.accessToken ||
      req.header("Authorization")?.replace("Bearer ", "") ||
      req.body.accessToken;

    if (!token) {
      throw new ApiErrors(401, "Unauthorized: No token provided");
    }

    const decodedToken = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);

    const user = await User.findById(decodedToken?._id).select("-password -refreshToken");

    if (!user) {
      throw new ApiErrors(401, "Unauthorized: User not found");
    }

    // ✅ Trial expired check (takes priority)
    if (
      user.membershipType === "Digital Membership Trial" &&
      user.trialEndDate &&
      new Date(user.trialEndDate) < new Date() &&
      user.hasUsedTrial
    ) {
      throw new ApiErrors(
        403,
        "Your free trial has expired. Please upgrade to continue.",
        "TRIAL_EXPIRED"
      );
    }

    // ❌ Inactive account (after trial check)
    if (!user.isActive) {
      throw new ApiErrors(403, "Account not activated. Please contact support.", "ACCOUNT_INACTIVE");
    }

    if (user.isDeleted) {
  throw new ApiErrors(403, "Your account has been deleted.");
}


    if (user.isDeleted) {
  throw new ApiErrors(403, "Your account has been deleted.");
}


    req.user = user;
    next();
  } catch (error) {
    console.error("JWT verification error:", error);

    if (error.name === "TokenExpiredError") {
      return next(new ApiErrors(401, "Your session has expired. Please log in again."));
    } else if (error.name === "JsonWebTokenError") {
      return next(new ApiErrors(401, "Invalid token. Please log in again."));
    } else if (error.name === "NotBeforeError") {
      return next(new ApiErrors(401, "Token not active yet. Please try again later."));
    } else {
      return next(new ApiErrors(401, "Unauthorized: Invalid or expired token."));
    }
  }
});

export const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      throw new ApiErrors(403, "Forbidden: You do not have access to this resource");
    }
    next();
  };
};
