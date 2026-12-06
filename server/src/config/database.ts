import mongoose from "mongoose"
import dotenv from "dotenv"

dotenv.config()

export const dbconnect = async (): Promise<void> => {
  try {
    const dburl = process.env.MONGODBURL as string
    await mongoose.connect(dburl)
    console.log("Database connected successfully")

    try {
      const db = mongoose.connection.db
      if (db) {
        const collections = await db.listCollections({ name: "shopkeepers" }).toArray()
        if (collections.length > 0) {
          const shopkeepersCol = db.collection("shopkeepers")
          const indexes = await shopkeepersCol.indexes()
          if (indexes.some((idx) => idx.name === "shopSlug_1")) {
            await shopkeepersCol.dropIndex("shopSlug_1")
            console.log("Dropped legacy index shopSlug_1 from shopkeepers")
          }
        }
      }
    } catch (indexErr: any) {
      console.warn("Index cleanup skipped:", indexErr?.message || indexErr)
    }
  } catch (e: any) {
    console.error("Error in connecting database:", e.message)
    process.exit(1)
  }
}
