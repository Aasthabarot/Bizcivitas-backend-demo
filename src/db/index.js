// db/connectDb.js
import mongoose from "mongoose";
import { dbName } from "../constants.js";
import seedAdmin from "../services/seedAdmin.js";

let isConnected = false; // ✅ guard

const connectDb = async () => {
  if (isConnected) {
    console.log("⚠️ MongoDB already connected. Skipping reinit.");
    return;
  }

  console.time("MongoDB Connection");

  try {
    const connectionInstance = await mongoose.connect(`${process.env.MONGO_URI}/${dbName}`, {
      useNewUrlParser: true,        // ✅ Safe to remove in Mongoose 6+, but kept for now if your version is older
      useUnifiedTopology: true,     // ✅ Same as above
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 10,
    });

    isConnected = true;
    console.timeEnd("MongoDB Connection");
    console.log(`✅ MongoDB connected at host: ${connectionInstance.connection.host}`);

    if (process.env.NODE_ENV !== "production") {
      console.time("Seed Admin");
      await seedAdmin();
      console.timeEnd("Seed Admin");
    }

  } catch (err) {
    console.timeEnd("MongoDB Connection");
    console.error("❌ MongoDB connection failed:", err);
    process.exit(1);
  }
};

export default connectDb;
