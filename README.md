# Sourav Photography — WhatsApp-Gated Client Photo Portal

A web portal for **Sourav Photography** (`Mejia`) where customers must **sign in with their WhatsApp number** before they can view your studio details and view/download photos from your Google Drive folder — **without ever exposing the raw Google Drive link**.

## How It Works

1. **You upload watermarked photos to Google Drive**
   - In Google Drive, right-click your photo folder -> **Share** -> set General access to **"Anyone with the link"** (**Viewer**).
   - Copy the Google Drive folder link.
2. **You paste the link in your Admin Panel**
   - Double-click `Start_Sourav_Gallery_Portal.bat` (or run `node server.js`).
   - Open `http://localhost:3000/admin` and log in (default password: `sourav123` — change it in the **Admin Password** tab).
   - Paste your Google Drive link in **Google Drive Galleries** and click **Save Gallery**.
   - Check/update your details anytime in **My Studio Details** (pre-filled with **Sourav Photography**, **736589 39**, **Mejia**).
3. **Customers sign in with WhatsApp to download**
   - Share your portal URL (`/` or `/?album=...`) with your customer instead of the Google Drive link.
   - The customer enters their **Name** and **WhatsApp Mobile Number**.
   - After signing in, they see:
     - Your **Studio Logo**, **Photographer Name**, **Studio Name**, **WhatsApp / Mobile**, **Address**, and **Watermark ID**.
     - All photos from the Google Drive folder with preview & **Download** / **Download All** buttons (served securely through the portal so the raw Google Drive URL stays hidden).
   - Every customer sign-in is saved in the **Customer Sign-Ins** tab (with CSV export).

## Sharing with Customers Online

To let customers open the link from their phone anywhere:
- **Option A (Free GitHub + Vercel hosting — ready to deploy):**
  1. Upload this folder to a **GitHub** repository (keep `data/` and `cloudflared.exe` excluded via `.gitignore`).
  2. Go to **Vercel** -> **Add New Project** -> import your GitHub repository -> **Deploy**.
  3. In Vercel **Project Settings -> Environment Variables**, add:
     - `ADMIN_PASSWORD` (your admin panel password)
     - `SESSION_SECRET` (any long random text)
  4. **For permanent data saving (recommended):** In Vercel **Storage / Marketplace**, add **Upstash Redis** (Free tier) and connect it to the project (this sets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` automatically so albums, studio details, custom logo, and customer sign-ins stay saved).
  5. Redeploy once after adding Environment Variables / Redis.
- **Option B (Free Node.js hosting):** Upload to **Render** or **Railway** (`npm start`). Set `ADMIN_PASSWORD` and `SESSION_SECRET` environment variables for production.
- **Option C (Quick share from your PC):** Run `Start_Sourav_Gallery_Portal.bat` and expose port `3000` with a tunnel tool (e.g. `cloudflared tunnel --url http://localhost:3000`), then send the generated `https://...` link to your customer.
