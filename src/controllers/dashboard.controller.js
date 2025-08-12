import ApiResponses from "../utils/ApiResponses.js";
import ApiErrors from "../utils/ApiErrors.js";
import asyncHandler from "../utils/asyncHandler.js";
import { Community } from "../models/community.model.js";
import { User } from "../models/user.model.js";
import { Event } from "../models/Event.model.js";
import { Payment } from "../models/payment.model.js";
import { ReferralSlip } from "../models/referralSlip.model.js";
import { RecordTYFCB } from "../models/recordTYFCB.model.js";
import { roles } from "../constants.js";
import mongoose from "mongoose";

// DASHBOARD STATS
const getDashboardStats = asyncHandler(async (req, res) => {
  try {
    const totalUsers = await User.countDocuments({ role: roles[0] });
    const totalCommunities = await Community.countDocuments();
    const totalCoreMembers = await User.countDocuments({ role: roles[1] });
    const totalEvents = await Event.countDocuments();

    const dashboardStats = {
      totalUsers,
      totalCommunities,
      totalCoreMembers,
      totalEvents,
    };

    return res.status(200).json(
      new ApiResponses(
        200,
        dashboardStats,
        "Dashboard stats fetched successfully"
      )
    );
  } catch (error) {
    console.log(error);
    throw new ApiErrors(500, "Failed to fetch dashboard stats");
  }
});

// UPCOMING EVENTS (Next 7 days)
const getUpcomingEvents = asyncHandler(async (req, res) => {
  try {
    const currentDate = new Date();
    const sevenDaysLater = new Date();
    sevenDaysLater.setDate(currentDate.getDate() + 7);

    const events = await Event.find().limit(100);

    const parseDate = (dateString) => {
      const parsed = new Date(dateString);
      if (!isNaN(parsed)) return parsed;
      const [day, month, year] = dateString.split("/");
      return new Date(`${year}-${month}-${day}`);
    };

    const formatDate = (dateObj) => {
      const options = {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      };
      return dateObj.toLocaleString("en-GB", options).replace(",", "");
    };

    const upcomingEvents = events
      .map((event) => {
        const eventDate = parseDate(event.date || event.startDate || event.eventDate);
        return { ...event.toObject(), rawDate: eventDate };
      })
      .filter((event) => event.rawDate >= currentDate && event.rawDate <= sevenDaysLater)
      .sort((a, b) => a.rawDate - b.rawDate)
      .slice(0, 5)
      .map((event) => ({
        ...event,
        date: formatDate(event.rawDate),
        rawDate: undefined,
      }));

    return res.status(200).json(
      new ApiResponses(
        200,
        upcomingEvents,
        "Upcoming events within the next 7 days fetched successfully"
      )
    );
  } catch (error) {
    console.log(error);
    throw new ApiErrors(500, "Failed to fetch upcoming events");
  }
});

// LAST REGISTERED USERS
const getLastRegisteredUsers = asyncHandler(async (req, res) => {
  try {
    const lastTenUsers = await User.find()
      .sort({ createdAt: -1 })
      .limit(10)
      .select("fname lname email membershipStatus createdAt");

    return res.status(200).json(
      new ApiResponses(
        200,
        lastTenUsers,
        "Last 10 registered users fetched successfully"
      )
    );
  } catch (error) {
    console.log(error);
    throw new ApiErrors(500, "Failed to fetch last 10 registered users");
  }
});

// LAST CORE MEMBERS
const getLastCoreMembers = asyncHandler(async (req, res) => {
  try {
    const lastFiveCoreMembers = await User.find({ role: roles[1] })
      .sort({ createdAt: -1 })
      .limit(7)
      .select("fname lname email mobile role createdAt");
    return res.status(200).json(
      new ApiResponses(
        200,
        lastFiveCoreMembers,
        "Last 5 core members fetched successfully"
      )
    );
  } catch (error) {
    console.log(error);
    throw new ApiErrors(500, "Failed to fetch last 5 core members");
  }
});

// PAYMENT TOTALS
const getPaymentTotals = asyncHandler(async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    if (!startDate || !endDate) {
      throw new ApiErrors(400, "Start date and end date are required");
    }

    const start = new Date(startDate);
    const end = new Date(endDate);

    const paymentTotals = await Payment.aggregate([
      {
        $match: {
          status: "success",
          createdAt: { $gte: start, $lte: end },
        },
      },
      {
        $group: {
          _id: {
            year: { $year: "$createdAt" },
            month: { $month: "$createdAt" },
          },
          totalAmount: { $sum: "$amount" },
        },
      },
      {
        $sort: { "_id.year": 1, "_id.month": 1 },
      },
      {
        $project: {
          _id: 0,
          month: {
            $let: {
              vars: {
                date: {
                  $dateFromParts: {
                    year: "$_id.year",
                    month: "$_id.month",
                    day: 1,
                  },
                },
              },
              in: {
                $concat: [
                  { $dateToString: { format: "%b", date: "$$date" } },
                  "-",
                  { $substr: [{ $toString: "$_id.year" }, 2, 2] },
                ],
              },
            },
          },
          totalAmount: 1,
        },
      },
    ]);

    const monthsBetween = [];
    const current = new Date(start.getFullYear(), start.getMonth(), 1);
    while (current <= end) {
      const monthLabel = `${current.toLocaleString("default", { month: "short" })}-${String(current.getFullYear()).slice(2)}`;
      monthsBetween.push(monthLabel);
      current.setMonth(current.getMonth() + 1);
    }

    const monthlyTotals = monthsBetween.map((month) => {
      const found = paymentTotals.find((t) => t.month === month);
      return found || { month, totalAmount: 0 };
    });

    return res.status(200).json(
      new ApiResponses(
        200,
        monthlyTotals,
        `Payment totals from ${startDate} to ${endDate} fetched successfully`
      )
    );
  } catch (error) {
    console.log(error);
    throw new ApiErrors(500, "Failed to fetch payment totals");
  }
});

// USER STATISTICS
const getUserStatistics = asyncHandler(async (req, res) => {
  try {
    const { startDate: start, endDate: end } = req.query;

    if (!start || !end) {
      throw new ApiErrors(400, "Start date and end date are required");
    }

    const selectedStartDate = new Date(start);
    const selectedEndDate = new Date(end);

    if (selectedStartDate > selectedEndDate) {
      throw new ApiErrors(400, "Start date cannot be after end date");
    }

    const getShortMonthName = (monthIndex) =>
      ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][monthIndex];

    const getMonthRange = (start, end) => {
      const result = [];
      const current = new Date(start.getFullYear(), start.getMonth(), 1);
      const last = new Date(end.getFullYear(), end.getMonth(), 1);
      while (current <= last) {
        result.push({
          year: current.getFullYear(),
          month: current.getMonth(),
          label: getShortMonthName(current.getMonth()),
        });
        current.setMonth(current.getMonth() + 1);
      }
      return result;
    };

    const monthRange = getMonthRange(selectedStartDate, selectedEndDate);

    const userGrowth = await User.aggregate([
      {
        $match: {
          createdAt: { $gte: selectedStartDate, $lte: selectedEndDate },
          role: roles[0],
        },
      },
      {
        $group: {
          _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
          count: { $sum: 1 },
        },
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]);

    const monthlyUserGrowth = monthRange.map(({ year, month, label }) => {
      const found = userGrowth.find(
        (g) => g._id.year === year && g._id.month === month + 1
      );
      return { month: `${label} ${year}`, users: found ? found.count : 0 };
    });

    return res.status(200).json(
      new ApiResponses(
        200,
        { userGrowth: monthlyUserGrowth },
        `User growth statistics from ${selectedStartDate.toDateString()} to ${selectedEndDate.toDateString()} fetched successfully`
      )
    );
  } catch (error) {
    console.error(error);
    throw new ApiErrors(500, "Failed to fetch user growth statistics");
  }
});

// UPCOMING EVENTS FOR A USER
const getUpcomingEventsForUser = asyncHandler(async (req, res) => {
  try {
    const currentDate = new Date();

    const events = await Event.find({
      participants: req.user._id,
    });

    const upcomingEvents = events
      .map((event) => {
        const date = new Date(event.date || event.startDate || event.eventDate);
        return { ...event.toObject(), date };
      })
      .filter((event) => event.date >= currentDate)
      .sort((a, b) => a.date - b.date);

    return res.status(200).json(
      new ApiResponses(200, upcomingEvents, "Upcoming events fetched successfully")
    );
  } catch (error) {
    throw new ApiErrors(500, "Failed to fetch upcoming events");
  }
});

// REFERRAL & TYFCB STATS
const getReferralAndTYFCBStats = asyncHandler(async (req, res) => {
  try {
    const userId = req.params.id ? req.params.id : req.user?._id;

    if (!userId) {
      throw new ApiErrors(400, "User ID is required");
    }

    const receivedReferrals = await ReferralSlip.countDocuments({ to: userId });
    const givenReferrals = await ReferralSlip.countDocuments({ from: userId });
    const receivedTYFCB = await RecordTYFCB.countDocuments({ to: userId });
    const givenTYFCB = await RecordTYFCB.countDocuments({ from: userId });

    const stats = {
      receivedReferrals,
      givenReferrals,
      receivedTYFCB,
      givenTYFCB,
    };

    return res.status(200).json({
      statusCode: 200,
      data: stats,
      message: "Referral and TYFCB statistics fetched successfully",
      success: true,
    });
  } catch (error) {
    console.log("Error:", error);
    throw new ApiErrors(
      error.statusCode || 500,
      error.message || "Failed to fetch referral and TYFCB statistics"
    );
  }
});

export {
  getDashboardStats,
  getUpcomingEvents,
  getLastRegisteredUsers,
  getLastCoreMembers,
  getPaymentTotals,
  getUserStatistics,
  getUpcomingEventsForUser,
  getReferralAndTYFCBStats,
};
