# How to Run DisasterAid (Explained Like You're 5) 🧸

DisasterAid is an app that helps people when there's a big flood.
People who need help ask for it. Helpers come and help. Kind people give food and money.

Let's make it run on your computer! Ask a grown-up to sit with you. 🙂

---

## 🧺 What you need in your toy box first

1. **Node** (version 24). It's the engine that makes the app go. 🚂
   Get it from <https://nodejs.org>.
2. **Docker Desktop.** It's a magic box that keeps the app's memory (the database) safe. 📦
   Get it from <https://www.docker.com/products/docker-desktop>.
   **Open Docker Desktop and leave it on.** The whale 🐳 must be awake!
3. **Git.** It fetches the app from the internet. 🎣

---

## 🪜 The steps (do them in order, like climbing a slide)

Open a **terminal** (the black window where you type words to the computer).

### Step 1: Bring the app home 🏠

```bash
git clone https://github.com/JoelJohny/Disaster-Management.git
cd Disaster-Management
```

### Step 2: Get all the building blocks 🧱

```bash
npm ci
```

This takes a little while. Go get a snack. 🍪

### Step 3: Make the secret notes file 📝

Make a copy of the file called `.env.example` and name the copy `.env`.

```bash
cp .env.example .env
```

(On Windows PowerShell you can also type `copy .env.example .env`.)
You don't need to change anything inside it.

### Step 4: Wake up the memory box 🐳

```bash
npm run db:up
```

This starts the database. The very first time, wait about one minute
so it can fill itself with pretend people and pretend floods.

### Step 5: Turn the app on! 🚀

```bash
npm run dev
```

Leave this window open. If you close it, the app goes to sleep. 😴

### Step 6: Look at it! 👀

Open your web browser and go to: **<http://localhost:4200>**

🎉 **You did it!**

---

## 🔑 Pretend people you can be

Every pretend person has the same password: **`Password@123`**

| Be this person | Type this email |
|---|---|
| 👑 The boss (Admin) | `admin@drms.local` |
| 🦸 A helper (Volunteer) | `arun@drms.local` |
| 🙋 Someone who needs help (Victim) | `priya@drms.local` |
| 🎁 A kind giver (Donor) | `lakshmi@drms.local` |

---

## 🌙 Bedtime: turning it off

1. In the window where the app is running, press **Ctrl** and **C** together.
2. Then put the memory box to sleep:

```bash
npm run db:down
```

Next time, you only need **Step 4** and **Step 5** again. 🌞

---

## 🩹 Uh-oh! Something went wrong

| What happened | What to do |
|---|---|
| It says Docker isn't running | Open Docker Desktop and wait for the whale 🐳 to stop wiggling. |
| It says a port is "already in use" | Something else is using the app's spot. Close other apps, or restart the computer. |
| The page won't log in | Wait one more minute after Step 4, then try again. |
| The pretend data looks messy | Type `npm run db:reset` to clean it all up like new. 🧹 |
| Still stuck | Ask a grown-up to read [RUNBOOK.md](RUNBOOK.md). It's the big-kid version. |
