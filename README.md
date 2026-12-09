# StorageBin
A self-hosted place to store files you don't need right now.

Created by **Onesimus Amponsah**
[GitHub](https://github.com/onesimusamponsah40-ai) · [LinkedIn](https://www.linkedin.com/in/onesimus-amponsah-7a033a373)

## About
StorageBin is for the files you aren't using right now but aren't ready to delete, like old photos, documents and anything else taking up space on your phone or computer. Unlike Google Drive or Dropbox, it isn't meant for everyday storage. It's a safe place to offload files and get them back whenever you need them. It's open source and self-hosted, so you run it on your own server and your files stay under your control.

## Features
- Upload, view and download files right in your browser
- Files are automatically sorted into **Photos**, **Documents** and **Other**
- Create folders inside each section to stay organized
- Confirmation that a file uploaded safely, so you can delete it from your device with confidence
- Trash with restore, so nothing is gone until you empty it
- Secure login with strong password rules
- Password reset through a code sent by email

## Built With
- JavaScript
- Node.js
- Express

## Installation

### Requirements
- A computer or server running Linux (or any system with Docker)
- [Docker](https://docs.docker.com/get-docker/) with Docker Compose
- Git
- A Gmail account with an [App Password](https://myaccount.google.com/apppasswords) (used to send password reset codes)

### Steps
1. Download StorageBin:
   ```bash
   git clone https://github.com/onesimusamponsah40-ai/Storagebin.git
   cd Storagebin
   ```

2. Create your settings file:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Enter your Gmail address and App Password, then save.

3. Start StorageBin:
   ```bash
   docker compose up -d --build
   ```

4. Open `http://YOUR-SERVER-IP:3000` in your browser and create an account.

### Where your files are stored
All uploads and the database are saved in the `data/` folder inside the StorageBin folder. Back up this folder to keep your files safe. Rebuilding or updating StorageBin does not delete it.

### Updating
```bash
git pull
docker compose up -d --build
```

## Status
🚧 In early development. Features are being built and tested.

## License
This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
