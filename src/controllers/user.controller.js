import { Profile } from "../models/profile.model.js";
import { User } from "../models/user.model.js";
import { Community } from "../models/community.model.js";
import { Payment } from "../models/payment.model.js";
import ApiErrors from "../utils/ApiErrors.js";
import ApiResponses from "../utils/ApiResponses.js";
import asyncHandler from "../utils/asyncHandler.js";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import { sendEmailWithCredentials } from "../services/credentialsEmail.js";
import { roles, membershipTypes, feeTypes, membershipFees , TRIAL_DAYS} from "../constants.js";
import bcrypt from "bcryptjs";
import vCard from "vcf";
import cron from "node-cron";
import mongoose from "mongoose";
import sendNotification from "../services/sendNofication.js"; // or wherever your sendNotification is

const generateAccessAndRefreshToken = async (userId) => {
  try {
    const user = await User.findById(userId);
    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();
    user.refreshToken = refreshToken;
    await user.save({ validateBeforeSave: false });
    return { accessToken, refreshToken };
  } catch (error) {
    throw new ApiErrors(500, "Something went wrong in token generation");
  }
};

const generateRandomPassword = (length = 12) => {
  return crypto.randomBytes(length).toString("hex").slice(0, length);
};
const checkUserRegistrationAndPayment = async (email, mobile, username) => {
  const query = [];
  if (email) query.push({ email });
  if (mobile) query.push({ mobile });
  if (username) query.push({ username });

  const existingUser = await User.findOne({ $or: query }).populate("paymentVerification");

  if (!existingUser) {
    return {
      isRegistered: false,
      user: null,
      paymentStatus: null,
      duplicateFields: [],
      message: "User not found",
    };
  }

  const duplicateFields = [];
  if (email && existingUser.email === email) duplicateFields.push("email");
  if (mobile && existingUser.mobile === mobile) duplicateFields.push("mobile");
  if (username && existingUser.username === username) duplicateFields.push("username");

  // 🌟 Handle Digital Membership Trial logic
  const isTrial = existingUser.membershipType === "Digital Membership Trial";
  const now = new Date();
  const isTrialActive = isTrial && existingUser.trialExpiresAt && new Date(existingUser.trialExpiresAt) > now;
  const isTrialExpired = isTrial && existingUser.trialExpiresAt && new Date(existingUser.trialExpiresAt) <= now;

  if (isTrial) {
    if (isTrialActive) {
      return {
        isRegistered: true,
        user: existingUser,
        paymentStatus: {
          isTrialActive: true,
          trialExpiresAt: existingUser.trialExpiresAt,
        },
        duplicateFields,
        message: "User is on active Digital Membership Trial",
      };
    } else if (isTrialExpired) {
      return {
        isRegistered: true,
        user: existingUser,
        paymentStatus: {
          isTrialActive: false,
          trialExpired: true,
          trialExpiresAt: existingUser.trialExpiresAt,
        },
        duplicateFields,
        message: "Trial has expired. Please upgrade your membership.",
      };
    }
  }

  // Regular payment calculation
  const paymentVerification = existingUser.paymentVerification || [];
  const completedPayments = paymentVerification.filter((payment) => payment.status === "completed");
  const pendingPayments = paymentVerification.filter((payment) => payment.status === "pending");

  const paymentStatus = {
    total: paymentVerification.length,
    completed: completedPayments.length,
    pending: pendingPayments.length,
    isFullyPaid: completedPayments.length === paymentVerification.length,
    completedFees: completedPayments.map((p) => ({
      feeType: p.feeType,
      amount: p.amount,
      date: p.createdAt,
      transactionId: p.razorpayPaymentId,
    })),
    pendingFees: pendingPayments.map((p) => ({
      feeType: p.feeType,
      amount: p.amount,
      status: p.status,
    })),
  };

  return {
    isRegistered: true,
    user: existingUser,
    paymentStatus,
    duplicateFields,
    message: `User already registered with ${existingUser.membershipType}`,
  };
};


const generateUniqueUsername = async (fname) => {
  const base = fname.toLowerCase().replace(/\s+/g, "");
  let username = base;
  let suffix = Math.floor(100 + Math.random() * 900); // 100–999

  while (await User.exists({ username })) {
    suffix = Math.floor(100 + Math.random() * 900);
    username = `${base}${suffix}`;
  }

  return username;
};

const registerUser = asyncHandler(async (req, res) => {
  const {
    fname,
    lname,
    email,
    mobile,
    referBy,
    region,
    country,
    state,
    city,
    membershipType,
    business,
    businessSubcategory,
    razorpay_order_id,
  } = req.body;

  // ✅ Clean and validate mobile number
  const cleanMobile = mobile && !isNaN(mobile) && Number(mobile) > 0 ? Number(mobile) : undefined;

  // 1. Validate required fields
  if ([fname, email, membershipType].some((f) => !f || f.trim() === "")) {
    throw new ApiErrors(400, "Required fields (fname, email, membershipType) are missing");
  }

  if (!membershipTypes.includes(membershipType)) {
    throw new ApiErrors(400, "Invalid membership type");
  }

  // 🔍 Validate location fields
  if (["Digital Membership", "Digital Membership Trial"].includes(membershipType)) {
    if (!country || !state || !city) {
      throw new ApiErrors(400, "country, state, and city are required for digital memberships");
    }
  } else {
    if (!region) {
      throw new ApiErrors(400, "region is required for non-digital memberships");
    }
  }

  // 2. Check for existing user or profile
  const userQuery = { email };
  if (cleanMobile) {
    userQuery.$or = [{ email }, { mobile: cleanMobile }];
  }

  const existingUser = await User.findOne(userQuery);

  if (existingUser) {
    const duplicateFields = [];
    if (existingUser.email === email) duplicateFields.push("email");
    if (cleanMobile && existingUser.mobile === cleanMobile) duplicateFields.push("mobile");

    throw new ApiErrors(409, `Registration failed: ${duplicateFields.join(", ")} already in use`, {
      duplicateFields,
    });
  }

  const existingProfile = await Profile.findOne({ "contactDetails.email": email });
  if (existingProfile) {
    throw new ApiErrors(409, "A profile with this email already exists. Please contact support.", {
      duplicateFields: ["email"],
    });
  }

  // 3. Generate a unique username
  const finalUsername = await generateUniqueUsername(fname);

  // 4. Handle Digital Membership Trial
  if (membershipType === "Digital Membership Trial") {
    const trialStartDate = new Date();
    const trialEndDate = new Date(trialStartDate);
    trialEndDate.setDate(trialEndDate.getDate() + 7); // 7-day trial

    const profile = await Profile.create({
      contactDetails: {
        email,
        ...(cleanMobile ? { mobileNumber: cleanMobile } : {}),
      },
    });

    const newPassword = generateRandomPassword();

    const user = await User.create({
      fname,
      lname,
      username: finalUsername,
      email,
      ...(cleanMobile ? { mobile: cleanMobile } : {}),
      ...(referBy ? { referBy } : {}),
      country,
      state,
      city,
      profile: profile._id,
      membershipType,
      role: "user",
      isActive: true,
      business,
      businessSubcategory,
      community: null,
      password: newPassword,
      trialStartDate,
      trialEndDate,
      trialStartedAt: trialStartDate,
      trialExpiresAt: trialEndDate,
    });

    await sendEmailWithCredentials(fname, email, newPassword);

    return res.status(201).json(
      new ApiResponses(
        201,
        {
          user: {
            _id: user._id,
            fname,
            lname,
            email,
            membershipType,
            trialStartDate,
            trialEndDate,
          },
          nextStep: "onboard_trial_user",
        },
        `Trial registration successful. Trial ends on ${trialEndDate.toLocaleString()}`
      )
    );
  }

  // 5. Handle Paid Memberships - Show payment step
  const expectedFee = membershipFees[membershipType]?.registration || 0;
  if (expectedFee > 0) {
    if (!razorpay_order_id) {
      throw new ApiErrors(400, "Razorpay order ID is required for paid membership");
    }

    return res.status(200).json(
      new ApiResponses(
        200,
        {
          razorpayOrderId: razorpay_order_id,
          amount: expectedFee,
          currency: "INR",
          membershipType,
          nextStep: "pay_with_razorpay",
        },
        "Please complete payment using Razorpay"
      )
    );
  }

  // 6. Handle Zero-fee Membership Registration
  const profile = await Profile.create({
    contactDetails: {
      email,
      ...(cleanMobile ? { mobileNumber: cleanMobile } : {}),
    },
  });

  let community = null;
  let communityId = null;
  let isConnectedToCore = false;

  if (referBy && membershipType !== "Digital Membership") {
    let currentReferrerId = referBy;

    while (currentReferrerId) {
      community = await Community.findOne({
        $or: [{ coreMembers: currentReferrerId }, { users: currentReferrerId }],
      });

      if (community) {
        isConnectedToCore =
          community.coreMembers.includes(currentReferrerId) ||
          community.users.includes(currentReferrerId);
        communityId = community._id;
        break;
      }

      const referrer = await User.findById(currentReferrerId);
      if (!referrer || referrer.referBy === currentReferrerId) break;
      currentReferrerId = referrer.referBy;
    }

    if (
      !isConnectedToCore &&
      ["Flagship Membership", "Industria Membership"].includes(membershipType)
    ) {
      await Profile.deleteOne({ _id: profile._id });
      throw new ApiErrors(
        403,
        "Referrer must be part of a community for Flagship or Industria Membership"
      );
    }
  }

  // 7. Create Community if needed
  if (membershipType === "Core Membership" && !communityId) {
    community = await Community.create({
      communityName: `${fname}'s Community`,
      ...(region ? { region } : {}),
      coreMembers: [],
      users: [],
    });

    communityId = community._id;
  }

  // 8. Create User
  const newPassword = generateRandomPassword();

  const user = await User.create({
    fname,
    lname,
    username: finalUsername,
    email,
    ...(cleanMobile ? { mobile: cleanMobile } : {}),
    ...(referBy ? { referBy } : {}),
    ...(membershipType === "Digital Membership" ? { country, state, city } : { region }),
    membershipType,
    business,
    businessSubcategory,
    community: membershipType === "Digital Membership" ? null : communityId,
    profile: profile._id,
    password: newPassword,
    role: "user",
    isActive: true,
    communityId,
    isConnectedToCore,
  });

  if (!user) {
    await Profile.deleteOne({ _id: profile._id });
    if (communityId && community) await Community.deleteOne({ _id: communityId });
    throw new ApiErrors(500, "Something went wrong in creating user");
  }

  // 9. Add user to community if applicable
  if (communityId && community) {
    if (membershipType === "Core Membership") {
      if (!community.coreMembers.includes(user._id)) {
        community.coreMembers.push(user._id);
      }
    } else if (["Flagship Membership", "Industria Membership"].includes(membershipType)) {
      if (!community.users.includes(user._id)) {
        community.users.push(user._id);
      }
    }
    await community.save();
  }

  // 10. Record payment info
  const paymentRecords = [
    {
      userId: user._id,
      membershipType,
      feeType: "registration",
      razorpayOrderId: null,
      razorpayPaymentId: null,
      razorpaySignature: null,
      status: "pending",
      amount: expectedFee,
    },
  ];

  try {
    const createdPayments = await Payment.insertMany(paymentRecords, { validateBeforeSave: true });
    user.paymentVerification = createdPayments.map((p) => p._id);
    await user.save({ validateBeforeSave: false });
  } catch (error) {
    await User.deleteOne({ _id: user._id });
    await Profile.deleteOne({ _id: profile._id });
    if (communityId && community) await Community.deleteOne({ _id: communityId });
    throw new ApiErrors(500, `Error creating payment records: ${error.message}`);
  }

  await sendEmailWithCredentials(fname, email, newPassword);

  const userWithCommunity = await User.findById(user._id)
    .populate("community", "communityName region _id")
    .select("-password -refreshToken");

  return res.status(201).json(
    new ApiResponses(
      201,
      {
        user: userWithCommunity,
        paymentStatus: {
          completed: 0,
          pending: 1,
        },
        nextStep: "complete_payments",
      },
      "Registration initiated. Complete the payment to activate account."
    )
  );
});






const assignUserToCommunity = async (userId) => {
  try {
    console.log(`🚀 Starting community assignment for user: ${userId}`);

    const user = await User.findById(userId).populate('community');
    if (!user) {
      throw new Error(`User not found: ${userId}`);
    }

    console.log(`👤 Processing user: ${user.fname} ${user.lname} (${user.membershipType})`);

    if (user.membershipType === "Digital Membership") {
      console.log(`ℹ️ Digital Membership - No community assignment needed`);
      return { success: true, message: "Digital membership - no community required" };
    }

    if (user.community) {
      console.log(`ℹ️ User already assigned to community: ${user.community.communityName}`);
      return { success: true, message: "User already has community assignment" };
    }

    let community = null;
    let communityId = null;
    let isConnectedToCore = false;

    if (user.referBy) {
      let currentReferrerId = user.referBy;
      console.log(`🔍 Starting community search for referBy: ${user.referBy}`);

      while (currentReferrerId) {
        console.log(`🔎 Checking referrer: ${currentReferrerId}`);

        community = await Community.findOne({
          $or: [
            { coreMembers: currentReferrerId },
            { users: currentReferrerId },
          ],
        });

        if (community) {
          isConnectedToCore = community.coreMembers.includes(currentReferrerId) || community.users.includes(currentReferrerId);
          communityId = community._id;
          console.log(`✅ Found community: ${community.communityName} (ID: ${communityId})`);
          console.log(`🔗 Referrer ${currentReferrerId} is connected to community`);
          break;
        }

        const referrer = await User.findById(currentReferrerId);
        if (!referrer || !referrer.referBy) {
          console.log(`❌ End of referrer chain at: ${currentReferrerId}`);
          break;
        }

        console.log(`⬆️ Moving up chain to referrer's referBy: ${referrer.referBy}`);
        currentReferrerId = referrer.referBy;

        if (currentReferrerId === user.referBy) {
          console.log(`❌ Circular reference detected, breaking loop`);
          break;
        }
      }
    }

    if (user.membershipType === "Core Membership" && !communityId) {
      console.log(`🏗️ Creating new community for Core Member: ${user.fname}`);
      community = await Community.create({
        communityName: `${user.fname}'s Community`,
        region: user.region,
        coreMembers: [],
        users: [],
      });
      communityId = community._id;
      console.log(`✅ Created new community: ${community.communityName} (ID: ${communityId})`);
    }

    if (!isConnectedToCore && ["Flagship Membership", "Industria Membership"].includes(user.membershipType)) {
      console.log(`❌ No community found for ${user.membershipType}`);
      throw new Error("User must be referred by someone connected to a community for Flagship or Industria Membership");
    }

    if (!communityId) {
      console.log(`⚠️ No community assignment possible for user ${user.fname} ${user.lname}`);
      return { success: false, message: "No community found for assignment" };
    }

       await User.findByIdAndUpdate(userId, { 
      community: communityId 
    });
    console.log(`🏢 COMMUNITY ASSIGNMENT: User ${user.fname} ${user.lname} (${user.membershipType}) is being added to community: "${community.communityName}" (ID: ${communityId})`);

    if (user.membershipType === "Core Membership") {
      if (!community.coreMembers.includes(userId)) {
        community.coreMembers.push(userId);
        await community.save();
        console.log(`✅ SUCCESS: User ${userId} (${user.fname} ${user.lname}) added as CORE MEMBER to community "${community.communityName}"`);
        console.log(`📊 Community "${community.communityName}" now has ${community.coreMembers.length} core members and ${community.users.length} regular members`);
      }
    } else if (["Flagship Membership", "Industria Membership"].includes(user.membershipType)) {
      if (!community.users.includes(userId)) {
        community.users.push(userId);
        await community.save();
        console.log(`✅ SUCCESS: User ${userId} (${user.fname} ${user.lname}) added as REGULAR MEMBER to community "${community.communityName}"`);
        console.log(`📊 Community "${community.communityName}" now has ${community.coreMembers.length} core members and ${community.users.length} regular members`);
      }
    }

    const updatedUser = await User.findById(userId)
      .populate('community', 'communityName region')
      .select("community fname lname membershipType");

    console.log(`\n🎯 FINAL VERIFICATION:`);
    console.log(`👤 User: ${updatedUser.fname} ${updatedUser.lname}`);
    console.log(`🎫 Membership Type: ${updatedUser.membershipType}`);
    console.log(`🏢 Assigned Community: ${updatedUser.community?.communityName || 'None'}`);
    console.log(`📍 Community Region: ${updatedUser.community?.region || 'N/A'}`);
    console.log(`🆔 Community ID: ${updatedUser.community?._id || 'None'}`);
    console.log(`✅ Community Assignment Status: ${updatedUser.community ? 'SUCCESS' : 'NO COMMUNITY ASSIGNED'}\n`);

    return {
      success: true,
      message: "User successfully assigned to community",
      community: {
        id: communityId,
        name: community.communityName,
        region: community.region
      }
    };

  } catch (error) {
    console.error(`❌ Error in community assignment for user ${userId}:`, error.message);
    return {
      success: false,
      message: error.message
    };
  }
};


const handlePaymentSuccess = asyncHandler(async (req, res) => {
  const {
    fname,
    lname,
    username,
    email,
    mobile,
    referBy,
    region,
    membershipType,
    business,
    businessSubcategory,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
  } = req.body;

  // 1. Validate required fields
  if ([fname, email, username, membershipType, razorpay_order_id, razorpay_payment_id, razorpay_signature].some((field) => !field || field.trim() === "")) {
    throw new ApiErrors(400, "Required fields (fname, email, username, membershipType, razorpay_order_id, razorpay_payment_id, razorpay_signature) are missing");
  }

  // 2. Validate membership type
  if (!membershipTypes.includes(membershipType)) {
    throw new ApiErrors(400, "Invalid membership type");
  }

  // 3. Check for existing user
  const userQuery = { $or: [{ email }, { username }] };
  if (mobile) userQuery.$or.push({ mobile });

  const existingUserCheck = await User.findOne(userQuery);
  if (existingUserCheck) {
    const duplicateFields = [];
    if (existingUserCheck.email === email) duplicateFields.push("email");
    if (existingUserCheck.username === username) duplicateFields.push("username");
    if (mobile && existingUserCheck.mobile === mobile) duplicateFields.push("mobile");

    throw new ApiErrors(409, `User already exists with provided ${duplicateFields.join(", ")}`);
  }

  // 4. Verify Razorpay payment
  const sha = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET);
  sha.update(`${razorpay_order_id}|${razorpay_payment_id}`);
  const digest = sha.digest("hex");

  if (digest !== razorpay_signature) {
    throw new ApiErrors(400, "Payment verification failed: Invalid signature");
  }

  // 5. Create profile
  const profile = await Profile.create({
    contactDetails: { mobileNumber: mobile || null, email },
  });

  if (!profile) {
    throw new ApiErrors(500, "Error creating profile");
  }

  // 6. Create user
  const user = await User.create({
    fname,
    lname,
    username,
    email,
    mobile: mobile || null,
    referBy,
    region,
    profile: profile._id,
    membershipType,
    role: membershipType === "Core Membership" ? "core-member" : "user",
    isActive: false,
    business,
    businessSubcategory,
  });

  // 7. Record payment information
  const expectedRegistrationFee = membershipFees[membershipType].registration;
  let paymentVerificationIds = [];
  let paymentRecords = [
    {
      userId: user._id,
      membershipType,
      feeType: "registration",
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      status: "completed",
      amount: expectedRegistrationFee,
    },
  ];

  if (membershipType !== "Digital Membership" && membershipFees[membershipType].annual > 0) {
    paymentRecords.push({
      userId: user._id,
      membershipType,
      feeType: "annual",
      razorpayOrderId: null,
      razorpayPaymentId: null,
      razorpaySignature: null,
      status: "pending",
      amount: membershipFees[membershipType].annual,
    });
  }

  try {
    const createdPayments = await Payment.insertMany(paymentRecords, { validateBeforeSave: true });
    paymentVerificationIds = createdPayments.map((payment) => payment._id);
  } catch (error) {
    console.error("Error creating payment records:", error.message, error.stack);
    await User.deleteOne({ _id: user._id });
    await Profile.deleteOne({ _id: profile._id });
    throw new ApiErrors(500, `Error creating payment records: ${error.message}`);
  }

  user.paymentVerification = paymentVerificationIds;
  await user.save({ validateBeforeSave: false });

  // 8. Handle Digital Membership activation
  if (membershipType === "Digital Membership") {
    user.isActive = true;
    user.renewalDate = new Date("2025-06-18T15:49:00Z");
    user.renewalDate.setFullYear(user.renewalDate.getFullYear() + 1);
    const newPassword = generateRandomPassword();
    user.password = newPassword;
    await user.save({ validateBeforeSave: false });
    await sendEmailWithCredentials(user.fname, user.email, newPassword);
  }

  // 9. Assign to community
  const communityResult = await assignUserToCommunity(user._id);

  if (communityResult.success) {
    console.log(`🎉 Payment completed and community assigned for user: ${user._id}`);
  } else {
    console.log(`⚠️ Payment completed but community assignment failed: ${communityResult.message}`);
  }

  // 10. Send response
  return res.status(201).json(
    new ApiResponses(
      201,
      {
        user: {
          _id: user._id,
          fname: user.fname,
          email: user.email,
          membershipType: user.membershipType,
          isActive: user.isActive,
          renewalDate: user.renewalDate,
        },
        paymentStatus: {
          completed: 1,
          pending: membershipType !== "Digital Membership" ? 1 : 0,
        },
        nextStep: user.isActive ? "login" : "complete_payments",
        communityAssignment: communityResult,
      },
      "Registration successful! Payment completed."
    )
  );
});


const validatePayment = asyncHandler(async (req, res) => {
  const {
    userId,
    email,
    feeType,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    membershipType,
  } = req.body;

  if (!userId || !feeType || !razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !membershipType) {
    throw new ApiErrors(400, "All payment fields, including membershipType, are required");
  }

  const user = await User.findById(userId).populate("paymentVerification");
  if (!user) {
    throw new ApiErrors(404, "User not found. Please register first.");
  }

  if (email && email !== user.email) {
    throw new ApiErrors(400, "Email does not match registered user.");
  }

  const validFeeTypes = {
    "Core Membership": ["registration", "annual", "community_launching"],
    "Flagship Membership": ["registration", "annual", "meeting"],
    "Industria Membership": ["registration", "annual", "meeting"],
    "Digital Membership": ["registration"],
  };

  if (!validFeeTypes[membershipType] || !validFeeTypes[membershipType].includes(feeType)) {
    throw new ApiErrors(400, `Invalid fee type ${feeType} for ${membershipType}`);
  }

  const isTrialUser = !user.membershipType || user.membershipType === "Trial";

  // Trial upgrade: Allow upgrade if membership is not yet set or is Trial
  if (!isTrialUser && user.membershipType !== membershipType) {
    throw new ApiErrors(400, "Membership type mismatch or already upgraded");
  }

  if (feeType !== "registration") {
    const registrationPayment = user.paymentVerification.find((p) => p.feeType === "registration");
    if (!registrationPayment || registrationPayment.status !== "completed") {
      throw new ApiErrors(403, "Please complete registration fee payment first");
    }
  }

  let paymentEntry = user.paymentVerification.find((entry) => entry.feeType === feeType);

  if (!paymentEntry) {
    const amount = membershipFees[membershipType][feeType];
    paymentEntry = await Payment.create({
      userId,
      membershipType,
      feeType,
      razorpayOrderId: null,
      razorpayPaymentId: null,
      razorpaySignature: null,
      status: "pending",
      amount,
    });
    user.paymentVerification.push(paymentEntry._id);
    await user.save({ validateBeforeSave: false });
  }

  if (paymentEntry.status === "completed") {
    throw new ApiErrors(400, `Payment for ${feeType} already completed`);
  }

  const sha = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET);
  sha.update(`${razorpay_order_id}|${razorpay_payment_id}`);
  const digest = sha.digest("hex");

  if (digest !== razorpay_signature) {
    throw new ApiErrors(400, "Payment verification failed: Invalid signature");
  }

  const updatedPayment = await Payment.findByIdAndUpdate(
    paymentEntry._id,
    {
      razorpayOrderId: razorpay_order_id,
      razorpayPaymentId: razorpay_payment_id,
      razorpaySignature: razorpay_signature,
      status: "completed",
    },
    { new: true }
  );

  if (!updatedPayment) {
    throw new ApiErrors(500, "Failed to update payment record");
  }

  // Upgrade trial user to selected membership
  if (isTrialUser && feeType === "registration") {
    user.membershipType = membershipType;
    user.role = membershipType === "Core Membership" ? "core-member" : "user";

    const pendingFees = Object.entries(membershipFees[membershipType])
      .filter(([key]) => key !== "registration")
      .map(([feeType, amount]) => ({
        userId: user._id,
        membershipType,
        feeType,
        amount,
        status: "pending",
      }));

    if (pendingFees.length > 0) {
      const newFees = await Payment.insertMany(pendingFees);
      user.paymentVerification.push(...newFees.map((p) => p._id));
    }
  }

  // Refresh user with updated payments
  const refreshedUser = await User.findById(user._id).populate("paymentVerification");

  const allPaymentsCompleted = refreshedUser.paymentVerification.every((entry) => entry.status === "completed");

  if (allPaymentsCompleted && !refreshedUser.isActive) {
    refreshedUser.isActive = true;
    refreshedUser.renewalDate = new Date("2025-06-18T15:49:00Z");
    refreshedUser.renewalDate.setFullYear(refreshedUser.renewalDate.getFullYear() + 1);
    const newPassword = generateRandomPassword();
    refreshedUser.password = newPassword;
    await refreshedUser.save({ validateBeforeSave: false });
    await sendEmailWithCredentials(refreshedUser.fname, refreshedUser.email, newPassword);
  } else {
    await refreshedUser.save({ validateBeforeSave: false });
  }

  return res.status(200).json(
    new ApiResponses(
      200,
      {
        user: {
          _id: refreshedUser._id,
          email: refreshedUser.email,
          membershipType: refreshedUser.membershipType,
          isActive: refreshedUser.isActive,
          renewalDate: refreshedUser.renewalDate,
        },
        paymentStatus: {
          completed: refreshedUser.paymentVerification.filter((p) => p.status === "completed").length,
          pending: refreshedUser.paymentVerification.filter((p) => p.status === "pending").length,
          pendingFees: refreshedUser.paymentVerification
            .filter((p) => p.status === "pending")
            .map((p) => ({
              feeType: p.feeType,
              amount: p.amount,
              status: p.status,
            })),
          isFullyPaid: allPaymentsCompleted,
        },
        nextStep: allPaymentsCompleted ? "login" : "complete_payments",
      },
      allPaymentsCompleted
        ? "All payments completed! Account activated."
        : `${feeType} payment verified successfully.`
    )
  );
});

const renewMembership = async () => {
  const currentDate = new Date();
  console.log("⏳ Running renewMembership at:", currentDate.toISOString());

  // 1. Check Digital Membership Trials
  const trialUsers = await User.find({
    membershipType: "Digital Membership Trial",
    hasUpgradedFromTrial: false,
  });

  for (const user of trialUsers) {
    const trialEnd = new Date(user.trialEndDate);
    const reminderDate = new Date(trialEnd.getTime() - 24 * 60 * 60 * 1000); // 🔁 1 day before

    // a. Reminder
    if (
      currentDate >= reminderDate &&
      currentDate < trialEnd &&
      !user._notifiedTrialReminder
    ) {
      const msg = "⏳ Your 7-day trial is ending tomorrow. Upgrade now to retain access.";
      await sendEmailWithCredentials(user.fname, user.email, msg, true);
      await sendNotification({
        userId: user._id,
        messageTitle: "Trial Ending Soon",
        messageBody: msg,
        type: "membership",
        action: "upgrade",
        metadata: { trial: "true" },
      });
      user._notifiedTrialReminder = true;
      await user.save();
    }

    // b. Expire Trial
    if (currentDate >= trialEnd && !user.hasUsedTrial) {
      const expiredMsg = "🚫 Your 7-day trial has expired. Please upgrade to continue using the platform.";
      await sendEmailWithCredentials(user.fname, user.email, expiredMsg, true);
      await sendNotification({
        userId: user._id,
        messageTitle: "Trial Expired",
        messageBody: expiredMsg,
        type: "membership",
        action: "upgrade",
        metadata: { trial: "true" },
      });
      user.isActive = false;
      user.hasUsedTrial = true;
      await user.save();
    }
  }

  // 2. Handle Paid Memberships Expiration
  const paidUsers = await User.find({
    membershipType: {
      $in: [
        "Core Membership",
        "Flagship Membership",
        "Industria Membership",
        "Digital Membership",
      ],
    },
    isActive: true,
  });

  for (const user of paidUsers) {
    const renewalDate = new Date(user.renewalDate);
    const reminderDate = new Date(renewalDate.getTime() - 24 * 60 * 60 * 1000); // 1 day before

    // a. Reminder
    if (
      currentDate >= reminderDate &&
      currentDate < renewalDate &&
      !user._notifiedRenewalReminder
    ) {
      const msg = `⏳ Your ${user.membershipType} will expire tomorrow. Renew to maintain your access.`;
      await sendEmailWithCredentials(user.fname, user.email, msg, true);
      await sendNotification({
        userId: user._id,
        messageTitle: "Membership Renewal Reminder",
        messageBody: msg,
        type: "membership",
        action: "renewal",
      });
      user._notifiedRenewalReminder = true;
      await user.save();
    }

    // b. Expiration
    if (currentDate >= renewalDate && !user._expiredNotified) {
      const expiredMsg = `🚫 Your ${user.membershipType} has expired. Renew now to regain access.`;
      await sendEmailWithCredentials(user.fname, user.email, expiredMsg, true);
      await sendNotification({
        userId: user._id,
        messageTitle: "Membership Expired",
        messageBody: expiredMsg,
        type: "membership",
        action: "renewal",
      });

      user.isActive = false;
      user._expiredNotified = true;
      await user.save();
    }
  }

  console.log("✅ Finished membership renewal cron\n");
};

// ⏱ Run every 5 seconds
cron.schedule("0 1 * * *", renewMembership);












const checkRegistrationStatus = asyncHandler(async (req, res) => {
  const { email, mobile, username } = req.query;

  if (!email && !mobile && !username) {
    throw new ApiErrors(400, "At least one identifier (email, mobile, or username) is required");
  }

  const registrationCheck = await checkUserRegistrationAndPayment(email, mobile, username);

  if (!registrationCheck.isRegistered) {
    return res.status(200).json(
      new ApiResponses(200, { isRegistered: false, duplicateFields: [] }, "User not found. Please register.")
    );
  }

  const { user, paymentStatus, duplicateFields } = registrationCheck;

  return res.status(200).json(
    new ApiResponses(
      200,
      {
        isRegistered: true,
        user: {
          _id: user._id,
          fname: user.fname,
          lname: user.lname,
          email: user.email,
          membershipType: user.membershipType,
          isActive: user.isActive,
          createdAt: user.createdAt,
        },
        paymentStatus,
        duplicateFields,
        nextStep: paymentStatus.isFullyPaid
          ? user.isActive
            ? "login"
            : "account_activation"
          : "complete_payments",
      },
      registrationCheck.message
    )
  );
});

const getUsersWithPaymentDetails = asyncHandler(async (req, res) => {
  if (req.user.role !== "admin") {
    throw new ApiErrors(403, "Access denied. Only admins can view this data.");
  }

  const users = await User.find({})
    .select(
      "fname lname email mobile membershipType isActive paymentVerification createdAt updatedAt business businessSubcategory membershipIcon trialExpiresAt"
    )
    .populate("paymentVerification")
    .lean();

  if (!users || users.length === 0) {
    return res
      .status(200)
      .json(new ApiResponses(200, { users: [] }, "No users found"));
  }

  const now = new Date();

  const usersWithPayments = users.map((user) => {
    const paymentVerification = Array.isArray(user.paymentVerification)
      ? user.paymentVerification
      : [];

    const isTrialUser = user.membershipType === "Digital Membership Trial";
    const trialExpiresAt = user.trialExpiresAt || null;
    const isTrialActive = isTrialUser && trialExpiresAt && new Date(trialExpiresAt) > now;
    const trialExpired = isTrialUser && trialExpiresAt && new Date(trialExpiresAt) <= now;

    const paymentSummary = {
      totalFees: paymentVerification.length,
      totalAmount: paymentVerification.reduce(
        (sum, fee) => sum + (fee.amount || 0),
        0
      ),
      completedFees: paymentVerification.filter(
        (fee) => fee.status === "completed"
      ).length,
      pendingFees: paymentVerification.filter((fee) => fee.status === "pending")
        .length,
      completedAmount: paymentVerification
        .filter((fee) => fee.status === "completed")
        .reduce((sum, fee) => sum + (fee.amount || 0), 0),
      pendingAmount: paymentVerification
        .filter((fee) => fee.status === "pending")
        .reduce((sum, fee) => sum + (fee.amount || 0), 0),
    };

    return {
      _id: user._id,
      fname: user.fname,
      lname: user.lname,
      email: user.email,
      mobile: user.mobile,
      membershipType: user.membershipType,
      businessCategory: user.business,
      subBusinessCategory: user.businessSubcategory,
      isActive: user.isActive,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      membershipIcon: user.membershipIcon || null,

      // ✅ Add trial info
      isTrialUser,
      trialExpiresAt,
      isTrialActive,
      trialExpired,

      // Payment info
      paymentVerification: paymentVerification.map((p) => ({
        feeType: p.feeType,
        amount: p.amount,
        status: p.status,
        transactionId: p.razorpayPaymentId,
        date: p.createdAt,
        paymentMethod: p.paymentMethod || "unknown",
        cashId: p.cashId,
        checkId: p.checkId,
      })),
      paymentSummary,
    };
  });

  return res.status(200).json(
    new ApiResponses(
      200,
      { users: usersWithPayments },
      "Users and payment details fetched successfully"
    )
  );
});


const loginUser = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
console.log("📥 Login attempt received:", { email, attemptedPassword: password });

  if ([email, password].some((field) => field?.trim() === "")) {
    throw new ApiErrors(406, "All fields are required");
  }

  const existedUser = await User.findOne({ email }).populate("paymentVerification");
  if (!existedUser) {
    throw new ApiErrors(401, "User does not exist in database");
  }

  // ✅ Skip payment validation for trial users
  if (existedUser.membershipType !== "Digital Membership Trial") {
    const paymentStatus = {
      completed: existedUser.paymentVerification.filter((p) => p.status === "completed").length,
      total: existedUser.paymentVerification.length,
      isFullyPaid: existedUser.paymentVerification.every((p) => p.status === "completed"),
    };

    if (!paymentStatus.isFullyPaid) {
      const pendingPayments = existedUser.paymentVerification.filter((p) => p.status === "pending");
      throw new ApiErrors(403, {
        message: "Account not activated. Please complete pending payments.",
        pendingPayments: pendingPayments.map((p) => ({
          feeType: p.feeType,
          amount: p.amount,
        })),
        userId: existedUser._id,
      });
    }
  }

  if (!existedUser.isActive) {
    throw new ApiErrors(403, "Account not activated. Please contact support.");
  }

  if (existedUser.isDeleted) {
  throw new ApiErrors(403, "Your account has been deleted.");
}

   

  const isPasswordValid = await existedUser.isPasswordCorrect(password);
  if (!isPasswordValid) {
    throw new ApiErrors(401, "Email or password is wrong");
  }
   console.log(`✅ Password match result for ${email}:`, isPasswordValid);

  const { accessToken, refreshToken } = await generateAccessAndRefreshToken(existedUser._id);

  const loggedInUser = await User.findById(existedUser._id)
    .populate("community", "communityName region _id")
    .select("-password -refreshToken");

  const userObject = loggedInUser.toObject();

  // ✅ Handle trial membership fields - support both old and new field names
  if (userObject.membershipType === "Digital Membership Trial") {
    // Get trial dates from either new or old field names
    const trialStartDate = userObject.trialStartDate || userObject.trialStartedAt;
    const trialEndDate = userObject.trialEndDate || userObject.trialExpiresAt;
    
    // Add trial fields to response
    if (trialStartDate) userObject.trialStartDate = trialStartDate;
    if (trialEndDate) userObject.trialEndDate = trialEndDate;
    
    // Set renewal date to trial end date
    userObject.renewalDate = trialEndDate || null;
    
    console.log("Trial user login - final fields:", {
      trialStartDate: userObject.trialStartDate,
      trialEndDate: userObject.trialEndDate,
      renewalDate: userObject.renewalDate
    });
  } else if (loggedInUser.credentialSentAt) {
    // For non-trial users, calculate renewal date from credentialSentAt
    const renewalDate = new Date(loggedInUser.credentialSentAt);
    renewalDate.setFullYear(renewalDate.getFullYear() + 1);
    userObject.renewalDate = renewalDate;
  }

  const options = {
    httpOnly: true,
    secure: true,
  };

  return res
    .status(202)
    .cookie("accessToken", accessToken, options)
    .cookie("refreshToken", refreshToken, options)
    .json(
      new ApiResponses(
        202,
        {
          user: userObject,
          refreshToken: refreshToken,
          accessToken: accessToken,
        },
        "User logged in successfully"
      )
    );
});




const logoutUser = asyncHandler(async (req, res) => {
  const { fcmToken } = req.body;

  if (!fcmToken) {
    return res
      .status(400)
      .json(
        new ApiResponses(
          400,
          {},
          "FCM token is required to proceed with the logout."
        )
      );
  }

  await User.findByIdAndUpdate(
    req.user._id,
    {
      $pull: {
        fcmTokens: fcmToken,
      },
      $unset: {
        refreshToken: 1,
      },
    },
    {
      new: true,
    }
  );

  const options = {
    httpOnly: true,
    secure: true,
  };

  return res
    .status(202)
    .clearCookie("accessToken", options)
    .clearCookie("refreshToken", options)
    .json(new ApiResponses(202, {}, "User logged out successfully"));
});

const getCurrentUser = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  const user = await User.findById(userId)
    .populate({
      path: "connections",
      select: "sender receiver isAccepted",
      populate: {
        path: "sender receiver",
        select: "avatar fname lname profile role",
        populate: {
          path: "profile",
          select: `
            professionalDetails.classification
            professionalDetails.companyName
            professionalDetails.myBusiness
            professionalDetails.industry
            professionalDetails.business
            professionalDetails.businessSubcategory
            addresses.address.city
            addresses.address.country
            addresses.address.state
          `,
        },
      },
    })
    .populate({
      path: "profile",
      select: `
        professionalDetails.classification
        professionalDetails.companyName
        professionalDetails.myBusiness
        professionalDetails.industry
        professionalDetails.business
        professionalDetails.businessSubcategory
        addresses.address.city
        addresses.address.country
        addresses.address.state
      `,
    })
    .populate({
      path: "paymentVerification",
      select: "feeType amount status razorpayPaymentId createdAt",
    });

  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  const paymentVerification = Array.isArray(user.paymentVerification)
    ? user.paymentVerification
    : [];

  const completedPayments = paymentVerification.filter((p) => p.status === "completed");
  const pendingPayments = paymentVerification.filter((p) => p.status === "pending");

  const paymentSummary = {
    totalFees: paymentVerification.length,
    totalAmount: paymentVerification.reduce((sum, p) => sum + (p.amount || 0), 0),
    completedFees: completedPayments.length,
    pendingFees: pendingPayments.length,
    completedAmount: completedPayments.reduce((sum, p) => sum + (p.amount || 0), 0),
    pendingAmount: pendingPayments.reduce((sum, p) => sum + (p.amount || 0), 0),
    isFullyPaid: paymentVerification.every((p) => p.status === "completed"),
  };

  const filteredConnections = user.connections
    .map((conn) => {
      const connUser = conn.sender?._id.toString() !== userId.toString()
        ? conn.sender
        : conn.receiver;

      if (!connUser) return null;

      return {
        _id: conn._id,
        user: {
          name: `${connUser.fname} ${connUser.lname}`,
          avatar: connUser.avatar,
          role: connUser.role || null,
          classification: connUser.profile?.professionalDetails?.classification || null,
          companyName: connUser.profile?.professionalDetails?.companyName || null,
          myBusiness: connUser.profile?.professionalDetails?.myBusiness || null,
          industry: connUser.profile?.professionalDetails?.industry || null,
          business: connUser.profile?.professionalDetails?.business || null,
          businessSubcategory: connUser.profile?.professionalDetails?.businessSubcategory || null,
          city: connUser.profile?.addresses?.address?.city || null,
          country: connUser.profile?.addresses?.address?.country || null,
          state: connUser.profile?.addresses?.address?.state || null,
        },
        isAccepted: conn.isAccepted,
      };
    })
    .filter(Boolean);

  const userObj = user.toObject();

  const responseData = {
    ...userObj,
    connections: filteredConnections,
    classification: user.profile?.professionalDetails?.classification || null,
    companyName: user.profile?.professionalDetails?.companyName || null,
    myBusiness: user.profile?.professionalDetails?.myBusiness || null,
    industry: user.profile?.professionalDetails?.industry || null,
    business: user.profile?.professionalDetails?.business || null,
    businessSubcategory: user.profile?.professionalDetails?.businessSubcategory || null,
    city: user.profile?.addresses?.address?.city || null,
    country: user.profile?.addresses?.address?.country || null,
    state: user.profile?.addresses?.address?.state || null,
    membershipIcon: user.membershipIcon || null,
    businessCategory: user.business,
    businessSubcategory: user.businessSubcategory,
    hasUsedTrial: user.hasUsedTrial || false,
    trialStartDate: user.trialStartDate || null,
    trialEndDate: user.trialEndDate || null,
    hasUpgradedFromTrial: user.hasUpgradedFromTrial || false,
    upgradedPlanType: user.upgradedPlanType || null,
    trialUpgradeDate: user.trialUpgradeDate || null,
    lastUpgradeDate: user.lastUpgradeDate || null,
    _notifiedTrialReminder: user._notifiedTrialReminder || false,
    _notifiedRenewalReminder: user._notifiedRenewalReminder || false,
    _expiredNotified: user._expiredNotified || false,
    renewalDate: user.renewalDate || null,
    paymentVerification: paymentVerification.map((p) => ({
      feeType: p.feeType,
      amount: p.amount,
      status: p.status,
      transactionId: p.razorpayPaymentId,
      date: p.createdAt,
    })),
    paymentVerificationStatus: paymentSummary.isFullyPaid,
    paymentSummary,
  };

  return res.status(200).json(
    new ApiResponses(200, responseData, "User fetched successfully")
  );
});



const getAllUsers = asyncHandler(async (req, res) => {
  try {
    if (!req.user?._id) {
      return res.status(401).json({
        status: 401,
        message: "Unauthorized: User not authenticated",
        details: [],
      });
    }

    const baseUrl = "https://backend.bizcivitas.com/api/v1/image/user";
    const membershipIconMap = {
      "Core Membership": `${baseUrl}/Core-Membership.png`,
      "Flagship Membership": `${baseUrl}/Flagship-Membership.png`,
      "Industria Membership": `${baseUrl}/Industria-Membership.png`,
      "Digital Membership": `${baseUrl}/Digital-Membership.png`,
    };

    const users = await User.find({
      role: { $ne: "admin" },
      _id: { $ne: req.user._id },
    })
      .populate({
        path: "profile",
        select: "professionalDetails addresses",
      })
      .populate({
        path: "paymentVerification",
        select: "feeType amount status razorpayPaymentId createdAt",
      })
      .populate({
        path: "community",
        select: "communityName _id region image",
      })
      .lean();

    if (!users || users.length === 0) {
      return res.status(200).json({
        status: 200,
        data: { users: [] },
        message: "No users found",
        success: true,
      });
    }

    const getCommunityData = async (user) => {
      if (user.membershipType === "Digital Membership") {
        return null;
      }

      if (user.community) {
        return {
          id: user.community._id,
          name: user.community.communityName,
          region: user.community.region,
          image: user.community.image,
        };
      }

      const userCommunity = await Community.findOne({
        $or: [{ coreMembers: user._id }, { users: user._id }],
      }).select("communityName _id region image");

      if (userCommunity) {
        return {
          id: userCommunity._id,
          name: userCommunity.communityName,
          region: userCommunity.region,
          image: userCommunity.image,
        };
      }

      return {
        id: null,
        name: null,
        region: null,
        image: null,
      };
    };

    const usersData = await Promise.all(
      users.map(async (user) => {
        const profile = user.profile || {};
        const professional = profile.professionalDetails || {};
        const address = profile.addresses?.address || {};

        const paymentVerification = Array.isArray(user.paymentVerification)
          ? user.paymentVerification
          : [];

        const completedPayments = paymentVerification.filter(
          (payment) => payment.status === "completed"
        );
        const pendingPayments = paymentVerification.filter(
          (payment) => payment.status === "pending"
        );

        const paymentSummary = {
          totalFees: paymentVerification.length,
          totalAmount: paymentVerification.reduce(
            (sum, fee) => sum + (fee.amount || 0),
            0
          ),
          completedFees: completedPayments.length,
          pendingFees: pendingPayments.length,
          completedAmount: completedPayments.reduce(
            (sum, fee) => sum + (fee.amount || 0),
            0
          ),
          pendingAmount: pendingPayments.reduce(
            (sum, fee) => sum + (fee.amount || 0),
            0
          ),
          isFullyPaid: paymentVerification.every(
            (p) => p.status === "completed"
          ),
        };

        const paymentVerificationStatus = paymentSummary.isFullyPaid;

        const community = await getCommunityData(user);

        return {
          user: {
            userId: user._id.toString(),
            name: `${user.fname || ""} ${user.lname || ""}`.trim(),
            avatar:
              user.avatar ||
              "https://icon-library.com/images/anonymous-avatar-icon/anonymous-avatar-icon-25.jpg",
            role: user.role || "user",
            companyName: professional.companyName || null,
            myBusiness: professional.myBusiness || null,
            industry: professional.industry || null,
            city: address.city || null,
            state: address.state || null,
            membershipType: user.membershipType || null,
            membershipIcon:
              membershipIconMap[user.membershipType] ||
              `${baseUrl}/default.svg`,
            business: user.business || null,
            businessSubcategory: user.businessSubcategory || null,
            email: user.email || "",
            mobile: user.mobile || null,
            region: user.region || "",
            isEmailVerified: user.isEmailVerified || false,
            username: user.username || "",
            referBy: user.referBy || null,
            profile: user.profile?._id?.toString() || null,
            connections: user.connections || [],
            membershipStatus: user.membershipStatus || false,
            isActive: user.isActive || false,
            isLogin: user.isLogin || 0,
            paymentVerification: paymentVerification.map((p) => ({
              feeType: p.feeType,
              amount: p.amount,
              status: p.status,
              transactionId: p.razorpayPaymentId,
              date: p.createdAt,
            })),
            paymentSummary,
            paymentVerificationStatus,
            isApproved: user.isApproved || false,
            onboardingComplete: user.onboardingComplete || false,
            fcmTokens: user.fcmTokens || [],
            renewalDate: user.renewalDate || null,
            createdAt: user.createdAt || null,
            updatedAt: user.updatedAt || null,
            community,
          },
        };
      })
    );

    return res.status(200).json({
      status: 200,
      data: { users: usersData },
      message: "Users fetched successfully",
      success: true,
    });
  } catch (error) {
    console.error("Error in getAllUsers:", error.message, error.stack);
    return res.status(500).json({
      status: 500,
      message: error.message || "Internal server error",
      details: [],
    });
  }
});


const refreshAccessToken = asyncHandler(async (req, res) => {
  try {
    const token = req.cookies?.refreshToken || req.body?.refreshToken;

    if (!token) {
      throw new ApiErrors(400, "Unauthorized request");
    }

    const decodedToken = jwt.verify(token, process.env.REFRESH_TOKEN_SECRET);

    const user = await User.findById(decodedToken._id);
    if (!user) {
      throw new ApiErrors(400, "Invalid refresh token");
    }

    if (token !== user?.refreshToken) {
      throw new ApiErrors(401, "Refresh token is expired or used");
    }

    const { accessToken, refreshToken } = await generateAccessAndRefreshToken(
      user._id
    );

    const options = {
      httpOnly: true,
      secure: true,
    };

    return res
      .status(200)
      .cookie("accessToken", accessToken, options)
      .cookie("refreshToken", refreshToken, options)
      .json(
        new ApiResponses(
          200,
          { accessToken, refreshToken },
          "Refresh access token successfully"
        )
      );
  } catch (error) {
    throw new ApiErrors(500, "Error while refreshing access token in server");
  }
});

const changeCurrentPassword = asyncHandler(async (req, res) => {
  const { oldPassword, newPassword } = req.body;

  const user = await User.findById(req.user?._id);
  const isPasswordCorrect = await user.isPasswordCorrect(oldPassword);

  if (!isPasswordCorrect) {
    throw new ApiErrors(400, "Invalid old password");
  }

  user.password = newPassword;
  await user.save({ validateBeforeSave: false });

  return res
    .status(200)
    .json(new ApiResponses(200, {}, "Password changed successfully"));
});

const deleteUser = asyncHandler(async (req, res) => {
  const userId = req.params.id || req.user?.id;

  const user = await User.findById(userId);
  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  const userRole = user.role;

  // 🔹 Delete the associated profile if it exists
  if (user.profile) {
    await Profile.findByIdAndDelete(user.profile);
  }

  // 🔹 Optionally remove the user from any community
  if (user.community) {
    await Community.updateMany(
      { $or: [{ coreMembers: userId }, { users: userId }] },
      { $pull: { coreMembers: userId, users: userId } }
    );
  }

  // 🔹 Delete the user
  await User.findByIdAndDelete(userId);

  const options = {
    httpOnly: true,
    secure: true,
  };

  return res
    .status(200)
    .clearCookie("refreshToken", options)
    .clearCookie("accessToken", options)
    .json(new ApiResponses(200, {}, `${userRole} deleted successfully`));
});


const searchAllUsers = asyncHandler(async (req, res) => {
  try {
    const filters = req.query;

    let users = await User.find({})
      .select(
        "fname lname _id email mobile referBy createdAt avatar region username gender isApproved isActive membershipStatus membershipType business businessSubcategory profile"
      )
      .populate([
  {
    path: "referBy",
    select: "fname lname",
  },
  {
    path: "profile",
    select:
      "professionalDetails.companyName professionalDetails.classification professionalDetails.industry addresses.address.city addresses.address.state myBio.hobbiesAndInterests",
  },
]);


    // ✅ Exclude admin and logged-in user
    const currentUserId = req.user._id.toString();
    users = users.filter((user) => {
      const isAdmin = user.email === "admin@gmail.com";
      const isSelf = user._id.toString() === currentUserId;
      return !isAdmin && !isSelf;
    });

    // Step 1: Map users into a flat, filterable format
    users = users.map((user) => ({
      id: user._id,
      fname: user.fname,
      lname: user.lname,
      avatar: user.avatar,
      username: user.username,
      gender: user.gender || "N/A",
      classification: user.profile?.professionalDetails?.classification || "N/A",
      companyName: user.profile?.professionalDetails?.companyName || "N/A",
      industry: user.profile?.professionalDetails?.industry || "N/A",
      city: user.profile?.addresses?.address?.city || "N/A",
      state: user.profile?.addresses?.address?.state || "N/A",
      region: user.region || "N/A",
      email: user.email,
      contactNo: user.mobile,
        hobbiesAndInterests: user.profile?.myBio?.hobbiesAndInterests || "N/A",

      business: user.business || "N/A",
      businessSubcategory: user.businessSubcategory || "N/A",
      membershipType: user.membershipType || "N/A",
      membershipStatus: user.membershipStatus?.toString() || "N/A",
      isActive: user.isActive?.toString() || "false",
      isApproved: user.isApproved?.toString() || "false",
      referredBy: user.referBy
        ? `${user.referBy.fname} ${user.referBy.lname}`
        : "N/A",
      joiningDate: user.createdAt,
    }));

    // Step 2: Keyword filtering (global search across all string fields)
    if (filters.keyword) {
      const keyword = filters.keyword.toLowerCase();

      users = users.filter((user) => {
        return Object.values(user).some(
          (val) =>
            typeof val === "string" &&
            val.toLowerCase().includes(keyword)
        );
      });

      delete filters.keyword; // prevent conflict with other filters
    }

    // Step 3: Field-based filtering
    if (Object.keys(filters).length > 0) {
      users = users.filter((user) => {
        return Object.entries(filters).every(([key, value]) => {
          const searchVal = value.toLowerCase();

          switch (key) {
            case "fname":
            case "lname":
            case "email":
            case "region":
            case "username":
            case "gender":
            case "companyName":
            case "classification":
            case "industry":
            case "city":
            case "state":
            case "business":
            case "businessSubcategory":
            case "membershipType":
              return user[key]?.toLowerCase().includes(searchVal);

            case "contactNo":
              return user.contactNo?.toString().includes(searchVal);

            case "isApproved":
            case "isActive":
            case "membershipStatus":
              return user[key] === searchVal;

            case "joiningDate":
              return (
                new Date(user.joiningDate)
                  .toISOString()
                  .toLowerCase()
                  .includes(searchVal)
              );

            default:
              return true; // ignore unknown keys
          }
        });
      });
    }

    // Step 4: Return result
    if (users.length === 0) {
      return res
        .status(200)
        .json(new ApiResponses(200, [], "No matching users found"));
    }

    return res
      .status(200)
      .json(new ApiResponses(200, users, "Users fetched successfully"));
  } catch (error) {
    console.error("Universal search error:", error);
    return res
      .status(500)
      .json(new ApiResponses(500, [], error.message || "Search failed"));
  }
});





const sendCredentials = asyncHandler(async (req, res) => {
  const userId = req.params.id;

  const user = await User.findById(userId);
  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  if (user.password) {
    return res
      .status(400)
      .json(new ApiResponses(400, {}, "User already has a password"));
  }

  try {
    const newPassword = generateRandomPassword();
    user.password = newPassword;
    await user.save({ validateBeforeSave: false });
    await sendEmailWithCredentials(user.fname, user.email, newPassword);
  } catch (error) {
    console.error("Failed to send email:", error);
    throw new ApiErrors(500, "Failed to send credentials via email");
  }

  return res
    .status(200)
    .json(new ApiResponses(200, {}, "Credentials sent successfully"));
});

const updateUser = asyncHandler(async (req, res) => {
  const userId = req.params.id;
  const updates = req.body;

  const user = await User.findById(userId).populate("profile");

  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  // Validate membershipType if being updated
  if (updates.membershipType && !membershipTypes.includes(updates.membershipType)) {
    throw new ApiErrors(400, "Invalid membership type");
  }

  // Check for duplicates on email, mobile, or username
  if (updates.email || updates.mobile || updates.username) {
    const duplicateUser = await User.findOne({
      $or: [
        updates.email ? { email: updates.email } : null,
        updates.mobile ? { mobile: updates.mobile } : null,
        updates.username ? { username: updates.username } : null
      ].filter(Boolean),
      _id: { $ne: userId },
    });

    if (duplicateUser) {
      const duplicateFields = [];
      if (duplicateUser.email === updates.email) duplicateFields.push("email");
      if (duplicateUser.mobile === updates.mobile) duplicateFields.push("mobile");
      if (duplicateUser.username === updates.username) duplicateFields.push("username");

      throw new ApiErrors(409, `Update failed: ${duplicateFields.join(", ")} already in use`, {
        duplicateFields,
      });
    }
  }

  // Sync profile if email or mobile updated
  if (user.profile && (updates.email || updates.mobile)) {
    if (updates.email) user.profile.contactDetails.email = updates.email;
    if (updates.mobile) user.profile.contactDetails.mobileNumber = updates.mobile;
    await user.profile.save();
  }

  // Hash password if updated
  if (updates.password) {
    const hashedPassword = await bcrypt.hash(updates.password, 10);
    updates.password = hashedPassword;
  }

  // Perform update
  const updatedUser = await User.findByIdAndUpdate(userId, updates, {
    new: true,
    runValidators: true,
  });

  if (!updatedUser) {
    throw new ApiErrors(500, "User update failed");
  }

  return res.status(200).json(
    new ApiResponses(200, updatedUser, `${updatedUser.role} updated successfully`)
  );
});


const generateVCard = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await User.findById(userId).populate("profile");
  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  if (!user.profile) {
    throw new ApiErrors(404, "User profile not found");
  }

  const baseUrl = process.env.BASE_URL || "https://backend.bizcivitas.com/api/v1";
  const vCardLink = `${baseUrl}/users/download-vcard/${userId}`;

  return res
    .status(200)
    .json(new ApiResponses(200, { vCardLink }, "vCard link generated successfully"));
});

const downloadVCard = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await User.findById(userId).populate("profile");
  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  if (!user.profile) {
    throw new ApiErrors(404, "User profile not found");
  }

  const card = new vCard();
  card.set("version", "3.0");

  card.set("fn", `${user.fname || ""} ${user.lname || ""}`.trim());
  card.set("n", `${user.lname || ""};${user.fname || ""};;;`);

  if (user.profile?.contactDetails?.email) {
    card.add("email", user.profile.contactDetails.email, { type: "WORK" });
  }

  if (user.profile?.contactDetails?.mobileNumber) {
    card.add("tel", user.profile.contactDetails.mobileNumber, { type: "CELL" });
  }

  if (user.profile?.contactDetails?.homeNumber) {
    card.add("tel", user.profile.contactDetails.homeNumber, { type: "HOME" });
  }

  if (user.profile?.professionalDetails?.companyName) {
    card.set("org", user.profile.professionalDetails.companyName);
  }

  if (user.profile?.professionalDetails?.companyAddress) {
    card.add("adr", `;;${user.profile.professionalDetails.companyAddress};;;;`, { type: "WORK" });
  }

  if (user.profile?.contactDetails?.socialNetworkLinks?.length > 0) {
    user.profile.contactDetails.socialNetworkLinks.forEach((link) => {
      if (link.link && link.name) {
        card.add("url", link.link, { type: link.name.toUpperCase() });
      }
    });
  }

  res.setHeader("Content-Type", "text/vcard; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${user.fname || "contact"}_${user.lname || "user"}.vcf"`
  );

  return res.status(200).send(card.toString());
});

const getCommunityMembers = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  const currentUser = await User.findById(userId).select("fname lname");
  if (!currentUser) {
    throw new ApiErrors(404, "User not found");
  }

  const community = await Community.findOne({
    $or: [{ coreMembers: userId }, { users: userId }],
  })
    .populate({
      path: "users coreMembers",
      select: "_id fname lname avatar role membershipType business businessSubcategory profile",
      populate: {
        path: "profile",
        select: "professionalDetails addresses",
      },
    })
    .select("name region image _id");

  if (!community) {
    throw new ApiErrors(400, "User is not associated with any community");
  }

  const allMembersBeforeFilter = [
    ...(community.users || []),
    ...(community.coreMembers || []),
  ];

  const allMembers = allMembersBeforeFilter.filter(
    (user) => user._id.toString() !== userId.toString()
  );

  if (!allMembers || allMembers.length === 0) {
    return res.status(200).json(
      new ApiResponses(
        200,
        {
          community: {
            id: community._id,
            name: community.name,
            region: community.region,
            image: community.image,
          },
          members: [],
        },
        "No other members found in the community"
      )
    );
  }

  // Base URL for membership icons
  const baseUrl = "https://backend.bizcivitas.com/api/v1/image/user";

  const membershipIconMap = {
    "Core Membership": `${baseUrl}/Core-Membership.png`,
    "Flagship Membership": `${baseUrl}/Flagship-Membership.png`,
    "Industria Membership": `${baseUrl}/Industria-Membership.png`,
    "Digital Membership": `${baseUrl}/Digital-Membership.png`,
  };

  const members = allMembers.map((user) => {
    const profile = user.profile || {};
    const professional = profile.professionalDetails || {};
    const address = profile.addresses?.address || {};

    return {
      user: {
        userId: user._id,
        name: `${user.fname || ""} ${user.lname || ""}`.trim(),
        avatar:
          user.avatar ||
          "https://icon-library.com/images/anonymous-avatar-icon/anonymous-avatar-icon-25.jpg",
        role: user.role || "user",
        companyName: professional.companyName || null,
        myBusiness: professional.myBusiness || null,
        industry: professional.industry || null,
        city: address.city || null,
        state: address.state || null,
        membershipType: user.membershipType || null,
        membershipIcon:
          membershipIconMap[user.membershipType] || `${baseUrl}/default.svg`,
        business: user.business || null,
        businessSubcategory: user.businessSubcategory || null,
      },
    };
  });

  return res.status(200).json(
    new ApiResponses(
      200,
      {
        community: {
          id: community._id,
          name: community.name,
          region: community.region,
          image: community.image,
        },
        members,
      },
      "Community members fetched successfully"
    )
  );
});


const getUserById = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  if (!req.user?._id) {
    throw new ApiErrors(401, "Unauthorized: User not authenticated");
  }

  const user = await User.findById(userId)
    .populate({
      path: "profile",
      select: `
        contactDetails 
        myBio 
        socialNetworkLinks 
        visibility 
        professionalDetails.classification 
        professionalDetails.companyName 
        professionalDetails.myBusiness 
        professionalDetails.industry 
        professionalDetails.business 
        professionalDetails.businessSubcategory
      `,
    })
    .populate({
      path: "connections",
      select: "sender receiver isAccepted",
      populate: {
        path: "sender receiver",
        select: "avatar fname lname",
      },
    })
    .populate({
      path: "paymentVerification",
      select: "feeType amount status razorpayPaymentId createdAt",
    })
    .populate({
      path: "community",
      select: "communityName _id region image",
    })
    .select("-password -refreshToken -fcmTokens")
    .lean({ getters: true });

  if (!user) {
    throw new ApiErrors(404, "User not found");
  }

  // Icon map
  const baseUrl = "https://backend.bizcivitas.com/api/v1/image/user";
  const iconMap = {
    "Core Membership": `${baseUrl}/core-Membership.png`,
    "Flagship Membership": `${baseUrl}/Flagship-Membership.png`,
    "Industria Membership": `${baseUrl}/Industria-Membership.png`,
    "Digital Membership": `${baseUrl}/Digital-Membership.png`,
  };

  // Handle community (populate or fallback)
  let community = null;
  if (user.membershipType !== "Digital Membership") {
    if (user.community) {
      community = {
        id: user.community._id,
        name: user.community.communityName,
        region: user.community.region,
        image: user.community.image,
      };
    } else {
      const userCommunity = await Community.findOne({
        $or: [{ coreMembers: userId }, { users: userId }],
      }).select("communityName _id region image");

      if (userCommunity) {
        community = {
          id: userCommunity._id,
          name: userCommunity.communityName,
          region: userCommunity.region,
          image: userCommunity.image,
        };
      }
    }
  }

  const paymentVerification = Array.isArray(user.paymentVerification)
    ? user.paymentVerification
    : [];
  const completedPayments = paymentVerification.filter(p => p.status === "completed");
  const pendingPayments = paymentVerification.filter(p => p.status === "pending");

  const paymentSummary = {
    totalFees: paymentVerification.length,
    totalAmount: paymentVerification.reduce((sum, p) => sum + (p.amount || 0), 0),
    completedFees: completedPayments.length,
    pendingFees: pendingPayments.length,
    completedAmount: completedPayments.reduce((sum, p) => sum + (p.amount || 0), 0),
    pendingAmount: pendingPayments.reduce((sum, p) => sum + (p.amount || 0), 0),
    isFullyPaid: paymentVerification.every((p) => p.status === "completed"),
  };

  const filteredConnections = user.connections
    .map((connection) => {
      let connectionUser = null;
      if (connection.sender?._id.toString() !== userId.toString()) {
        connectionUser = {
          _id: connection.sender?._id,
          name: `${connection.sender?.fname} ${connection.sender?.lname}`.trim(),
          avatar: connection.sender?.avatar,
        };
      } else if (connection.receiver?._id.toString() !== userId.toString()) {
        connectionUser = {
          _id: connection.receiver?._id,
          name: `${connection.receiver?.fname} ${connection.receiver?.lname}`.trim(),
          avatar: connection.receiver?.avatar,
        };
      }
      if (connectionUser) {
        return {
          _id: connection._id,
          user: connectionUser,
          isAccepted: connection.isAccepted,
        };
      }
      return null;
    })
    .filter(Boolean);

  const userData = {
    _id: user._id,
    fname: user.fname || "",
    lname: user.lname || "",
    email: user.email || "",
    mobile: user.mobile || null,
    username: user.username || "",
    role: user.role || "user",
    region: user.region || "",
    isActive: user.isActive || false,
    membershipStatus: user.membershipStatus || false,
    hasUsedTrial: user.hasUsedTrial || false,
    trialStartDate: user.trialStartDate || null,
    trialEndDate: user.trialEndDate || null,
    hasUpgradedFromTrial: user.hasUpgradedFromTrial || false,
    upgradedPlanType: user.upgradedPlanType || null,
    trialUpgradeDate: user.trialUpgradeDate || null,
    lastUpgradeDate: user.lastUpgradeDate || null,
    totalPaidAmount: user.totalPaidAmount || 0,
    paymentStatus: user.paymentStatus || "",
    avatar: user.avatar || null,
    profile: user.profile
      ? {
          ...user.profile,
          visibility: user.profile.visibility || { professionalDetails: true },
        }
      : null,
    connections: filteredConnections,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
    joiningDate: user.createdAt || null,
    membershipType: user.membershipType || "",
    membershipIcon: user.membershipIcon || iconMap[user.membershipType] || `${baseUrl}/default.png`,
    businessCategory: user.business,
    businessSubcategory: user.businessSubcategory,
    paymentVerification: paymentVerification.map((p) => ({
      feeType: p.feeType,
      amount: p.amount,
      status: p.status,
      transactionId: p.razorpayPaymentId,
      date: p.createdAt,
    })),
    paymentVerificationStatus: paymentSummary.isFullyPaid,
    paymentSummary,
    community,
  };

  return res.status(200).json(
    new ApiResponses(200, { user: userData }, "User details fetched successfully")
  );
});

const recordManualPayment = asyncHandler(async (req, res) => {
  const {
    fname,
    lname,
    email,
    mobile,
    referBy,
    region,
    country,
    state,
    city,
    membershipType,
    business,
    businessSubcategory,
    feeType,
    amount,
  } = req.body;

  // Validate required fields
  if (!fname || !email || !membershipType) {
    throw new ApiErrors(400, "Required fields (fname, email, membershipType) are missing");
  }

  if (!membershipTypes.includes(membershipType)) {
    throw new ApiErrors(400, "Invalid membership type");
  }

  // Validate location fields
  if (["Digital Membership", "Digital Membership Trial"].includes(membershipType)) {
    if (!country || !state || !city) {
      throw new ApiErrors(400, "Country, state, and city are required for Digital or Trial Memberships");
    }
  } else {
    if (!region) {
      throw new ApiErrors(400, "Region is required for non-Digital Membership types");
    }
  }

  // Check for existing user
  let user = await User.findOne({ email });

  if (!user) {
    // Clean and validate mobile
    const cleanMobile = mobile && !isNaN(mobile) && Number(mobile) > 0 ? Number(mobile) : undefined;

    // Create profile
    const profile = await Profile.create({
      contactDetails: {
        email,
        ...(cleanMobile ? { mobileNumber: cleanMobile } : {}),
      },
    });

    // Generate username and password
    const finalUsername = await generateUniqueUsername(fname);
    const newPassword = generateRandomPassword(); // Plaintext - schema will hash

    const baseUserData = {
      fname,
      lname,
      username: finalUsername,
      email,
      ...(cleanMobile ? { mobile: cleanMobile } : {}),
      ...(referBy ? { referBy } : {}),
      password: newPassword,
      membershipType,
      role: "user",
      business,
      businessSubcategory,
      profile: profile._id,
      isActive: true,
    };

    // Handle Digital Membership Trial
    if (membershipType === "Digital Membership Trial") {
      const trialStartDate = new Date();
      const trialEndDate = new Date(trialStartDate);
      trialEndDate.setDate(trialEndDate.getDate() + 7);

      user = await User.create({
        ...baseUserData,
        country,
        state,
        city,
        trialStartDate,
        trialEndDate,
      });

      await sendEmailWithCredentials(fname, email, newPassword, membershipType);

      return res.status(200).json(
        new ApiResponses(
          200,
          {
            user: {
              _id: user._id,
              fname,
              lname,
              email,
              username: finalUsername,
              membershipType,
              trialStartDate,
              trialEndDate,
              isActive: true,
            },
            paymentStatus: null,
            nextStep: "onboard_trial_user",
          },
          `Trial membership registered. Expires on ${trialEndDate.toLocaleString()}`
        )
      );
    }

    // Handle community logic for non-trial memberships
    let community = null;
    let communityId = null;
    let isConnectedToCore = false;

    if (referBy && membershipType !== "Digital Membership") {
      let currentReferrerId = referBy;
      while (currentReferrerId) {
        community = await Community.findOne({
          $or: [{ coreMembers: currentReferrerId }, { users: currentReferrerId }],
        });
        if (community) {
          isConnectedToCore =
            community.coreMembers.includes(currentReferrerId) ||
            community.users.includes(currentReferrerId);
          communityId = community._id;
          break;
        }
        const referrer = await User.findById(currentReferrerId);
        if (!referrer || referrer.referBy === currentReferrerId) break;
        currentReferrerId = referrer.referBy;
      }

      if (
        !isConnectedToCore &&
        ["Flagship Membership", "Industria Membership"].includes(membershipType)
      ) {
        await Profile.deleteOne({ _id: profile._id });
        throw new ApiErrors(
          403,
          "Referrer must be part of a community for Flagship or Industria Membership"
        );
      }
    }

    // Create community if needed
    if (membershipType === "Core Membership" && !communityId) {
      community = await Community.create({
        communityName: `${fname}'s Community`,
        ...(region ? { region } : {}),
        coreMembers: [],
        users: [],
      });
      communityId = community._id;
    }

    // Set renewal date based on membership type
    const now = new Date();
    let renewalDate = null;
    if (membershipType === "Core Membership") {
      renewalDate = new Date(now.setFullYear(now.getFullYear() + 2));
    } else if (
      ["Digital Membership", "Flagship Membership", "Industria Membership"].includes(membershipType)
    ) {
      renewalDate = new Date();
      renewalDate.setFullYear(renewalDate.getFullYear() + 1);
    }

    // Create user
    user = await User.create({
      ...baseUserData,
      ...(membershipType === "Digital Membership"
        ? { country, state, city }
        : { region }),
      community: membershipType === "Digital Membership" ? null : communityId,
      communityId,
      isConnectedToCore,
      renewalDate,
    });

    if (!user) {
      await Profile.deleteOne({ _id: profile._id });
      if (communityId && community) await Community.deleteOne({ _id: communityId });
      throw new ApiErrors(500, "Something went wrong in creating user");
    }

    // Add user to community
    if (communityId && community) {
      if (membershipType === "Core Membership") {
        community.coreMembers.push(user._id);
      } else if (["Flagship Membership", "Industria Membership"].includes(membershipType)) {
        community.users.push(user._id);
      }
      await community.save();
    }

    await sendEmailWithCredentials(fname, email, newPassword, membershipType);
  }

  // Record manual payment
  if (!feeType || !amount) {
    throw new ApiErrors(400, "feeType and amount are required to record manual payment");
  }

  const payment = await Payment.create({
    userId: user._id,
    membershipType,
    feeType,
    amount,
    status: "completed",
  });

  user.paymentVerification = user.paymentVerification || [];
  user.paymentVerification.push(payment._id);
  await user.save({ validateBeforeSave: false });

  // Check payment status
  const refreshedUser = await User.findById(user._id).populate("paymentVerification");
  const allPaymentsCompleted = refreshedUser.paymentVerification.every(
    (entry) => entry.status === "completed"
  );

  // Fetch user with community details
  const userWithCommunity = await User.findById(user._id)
    .populate("community", "communityName region _id")
    .select("-password -refreshToken");

  // Send response
  return res.status(201).json(
    new ApiResponses(
      201,
      {
        user: userWithCommunity,
        paymentStatus: {
          completed: refreshedUser.paymentVerification.filter((p) => p.status === "completed").length,
          pending: refreshedUser.paymentVerification.filter((p) => p.status === "pending").length,
          pendingFees: refreshedUser.paymentVerification
            .filter((p) => p.status === "pending")
            .map((p) => ({
              feeType: p.feeType,
              amount: p.amount,
              status: p.status,
            })),
          isFullyPaid: allPaymentsCompleted,
        },
        nextStep: allPaymentsCompleted ? "login" : "complete_payments",
      },
      "Manual payment recorded and user registered successfully"
    )
  );
});




const handleRazorpayUpgrade = asyncHandler(async (req, res) => {
  const {
    userId,
    razorpayPaymentId,
    razorpayOrderId,
    razorpaySignature,
    upgradeTo
  } = req.body;

  if (!membershipTypes.includes(upgradeTo) || upgradeTo === "Digital Membership Trial") {
    return res.status(400).json({ error: "Invalid upgrade target." });
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.status(404).json({ error: "User not found." });
  }

  const isTrialUser = user.membershipType === "Digital Membership Trial";
  const isExpired = user.renewalDate && new Date(user.renewalDate) < new Date();
  const alreadyUpgraded = user.hasUpgradedFromTrial || user.hasUsedTrial;

  if (upgradeTo === "Digital Membership Trial" || (isTrialUser && alreadyUpgraded)) {
    return res.status(400).json({ error: "User not eligible for this upgrade." });
  }

  if (!isTrialUser && !isExpired && user.isActive) {
    return res.status(400).json({ error: "Current membership is still active." });
  }

  const amount = membershipFees[upgradeTo].registration;

  const payment = await Payment.create({
    userId,
    membershipType: upgradeTo,
    feeType: "registration",
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    amount,
    status: "completed",
    paymentMethod: "razorpay",
  });

  const renewalYears = upgradeTo === "Core Membership" ? 2 : 1;

  user.membershipType = upgradeTo;
  user.renewalDate = new Date(new Date().setFullYear(new Date().getFullYear() + renewalYears));
  user.isActive = true;
  user.membershipStatus = true;
  user.paymentVerification.push(payment._id);
  user.role = upgradeTo === "Core Membership" ? "core-member" : "user";

  // 🔁 If upgrading from trial
  if (isTrialUser) {
    user.hasUpgradedFromTrial = true;
    user.hasUsedTrial = true;
    user.trialUpgradeDate = new Date();
    user.upgradedPlanType = upgradeTo;
  }

  // ✅ Always update lastUpgradeDate for tracking
  user.lastUpgradeDate = new Date();

  // Reset flags
  user._expiredNotified = false;
  user._notifiedRenewalReminder = false;

  await user.save();

  await sendNotification({
    userId: user._id,
    messageTitle: `Upgrade Successful: ${upgradeTo}`,
    messageBody: `Hi ${user.fname}, your account has been successfully upgraded to ${upgradeTo}.`,
    type: "membership",
    action: "upgrade",
    metadata: {
      upgradedFrom: isTrialUser ? "Digital Membership Trial" : user.membershipType,
      upgradedTo: upgradeTo,
      paymentId: payment._id,
    },
  });

  console.log(`📩 Razorpay upgrade success for ${user.email} to ${upgradeTo}`);
  res.status(200).json({
    success: true,
    message: `Successfully upgraded to ${upgradeTo}`,
    data: {
      membershipType: user.membershipType,
      paymentId: payment._id,
    },
  });
});



const handleManualUpgrade = asyncHandler(async (req, res) => {
  const { userId, upgradeTo, paymentMethod, transactionRef } = req.body;

  if (!membershipTypes.includes(upgradeTo) || upgradeTo === "Digital Membership Trial") {
    return res.status(400).json({ error: "Invalid upgrade plan." });
  }

  if (!["cash", "check"].includes(paymentMethod)) {
    return res.status(400).json({ error: "Invalid payment method." });
  }

  const user = await User.findById(userId);
  if (!user) {
    return res.status(404).json({ error: "User not found." });
  }

  const isTrialUser = user.membershipType === "Digital Membership Trial";
  const isExpired = user.renewalDate && new Date(user.renewalDate) < new Date();
  const alreadyUpgraded = user.hasUpgradedFromTrial || user.hasUsedTrial;

  if (upgradeTo === "Digital Membership Trial" || (isTrialUser && alreadyUpgraded)) {
    return res.status(400).json({ error: "User not eligible for upgrade." });
  }

  if (!isTrialUser && !isExpired && user.isActive) {
    return res.status(400).json({ error: "Membership still active. Cannot upgrade now." });
  }

  const amount = membershipFees[upgradeTo].registration;

  const paymentData = {
    userId,
    membershipType: upgradeTo,
    feeType: "registration",
    amount,
    status: "completed",
    paymentMethod,
  };

  if (paymentMethod === "cash") {
    paymentData.cashId = transactionRef;
  } else {
    paymentData.checkId = transactionRef;
  }

  const payment = await Payment.create(paymentData);

  const renewalYears = upgradeTo === "Core Membership" ? 2 : 1;

  user.membershipType = upgradeTo;
  user.renewalDate = new Date(new Date().setFullYear(new Date().getFullYear() + renewalYears));
  user.isActive = true;
  user.membershipStatus = true;
  user.role = upgradeTo === "Core Membership" ? "core-member" : "user";
  user.paymentVerification.push(payment._id);

  if (isTrialUser) {
    user.hasUpgradedFromTrial = true;
    user.hasUsedTrial = true;
    user.trialUpgradeDate = new Date();
    user.upgradedPlanType = upgradeTo;
  }

  // ✅ Always set this on any upgrade
  user.lastUpgradeDate = new Date();

  // Clear expired flags
  user._expiredNotified = false;
  user._notifiedRenewalReminder = false;

  await user.save();

  await sendNotification({
    userId: user._id,
    messageTitle: `Upgrade Successful: ${upgradeTo}`,
    messageBody: `Hi ${user.fname}, your account has been successfully upgraded to ${upgradeTo}.`,
    type: "membership",
    action: "upgrade",
    metadata: {
      upgradedFrom: isTrialUser ? "Digital Membership Trial" : user.membershipType,
      upgradedTo: upgradeTo,
      paymentId: payment._id,
    },
  });

  res.status(200).json({
    success: true,
    message: `User upgraded to ${upgradeTo} via ${paymentMethod}`,
    data: {
      membershipType: user.membershipType,
      paymentId: payment._id,
    },
  });
});




const softDeleteUser = asyncHandler(async (req, res) => {
  const userId = req.params.userId || req.user._id;
  const reason = req.body.reason || "No reason provided";

  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError(404, "User not found");
  }

  if (user.isDeleted) {
    return res.status(200).json({
      success: true,
      message: "User is already soft-deleted",
    });
  }

  user.isDeleted = true;
  user.deletedReason = reason;
  await user.save();

  res.status(200).json({
    success: true,
    message: "User soft-deleted successfully",
    user: {
      _id: user._id,
      fname: user.fname,
      lname: user.lname,
      email: user.email,
      isDeleted: user.isDeleted,
      deletedReason: user.deletedReason,
    },
  });
});




export {
  registerUser,
  loginUser,
  logoutUser,
  refreshAccessToken,
  deleteUser,
  getCurrentUser,
  getAllUsers,
  changeCurrentPassword,
  searchAllUsers,
  sendCredentials,
  updateUser,
  generateVCard,
  downloadVCard,
  validatePayment,
  checkRegistrationStatus,
  getUsersWithPaymentDetails,
  getCommunityMembers,
  getUserById,
   handlePaymentSuccess,
   assignUserToCommunity,
   recordManualPayment,
   renewMembership,
   softDeleteUser ,

 handleManualUpgrade,
   handleRazorpayUpgrade,
};