/**
 * Public web address of the app. Links sent to customers must work on any
 * phone, so they always use the website, also when they are made in the
 * desktop app (which itself runs on localhost).
 */
export const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || "https://ken-tracker-olive.vercel.app").replace(/\/+$/, "");
