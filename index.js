require('dotenv').config(); // loads secrets from the .env file into process.env
if (!process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET is missing. Add it to the .env file.');
  process.exit(1);
}
const express = require('express');
const db = require('./database.js');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const session = require('express-session');
const nodemailer = require('nodemailer');
// Where uploaded files live. Docker sets UPLOAD_DIR to a folder outside the container;
// on your Mac it falls back to the normal "uploads" folder.
const UPLOAD_DIR = process.env.UPLOAD_DIR || 'uploads';
fs.mkdirSync(UPLOAD_DIR, { recursive: true }); // create it if it's missing
const upload = multer({ dest: UPLOAD_DIR });
const app = express();
app.set('view engine', 'ejs');

// ---------- Email ----------
// The Gmail address and App Password come from the .env file, never from the code.
const mailer = process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD
  ? nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
    })
  : null;

// purpose is 'reset' (forgot password) or 'verify' (confirm a new account's email)
async function sendCodeEmail(email, code, purpose) {
  const subject = purpose === 'verify'
    ? 'Verify your StorageBin email'
    : 'Your StorageBin password reset code';
  const intro = purpose === 'verify'
    ? 'Welcome to StorageBin! Your email verification code is:'
    : 'Your StorageBin password reset code is:';

  if (!mailer) {
    // No Gmail set up yet: print the code in the Terminal so you can still test
    console.log('[TEST MODE] No Gmail set up. ' + purpose + ' code for ' + email + ': ' + code);
    return;
  }
  await mailer.sendMail({
    from: '"StorageBin" <' + process.env.GMAIL_USER + '>',
    to: email,
    subject: subject,
    text: intro + ' ' + code + '. It expires in 15 minutes. ' +
          "If this wasn't you, you can ignore this email.",
    html: '<p>' + intro + '</p>' +
          '<p style="font-size:28px;font-weight:bold;letter-spacing:4px">' + code + '</p>' +
          '<p>It expires in 15 minutes.</p>' +
          "<p style=\"color:#666\">If this wasn't you, you can ignore this email.</p>"
  });
}

// A random 6-digit code, like 048213 (padStart keeps the leading zeros)
function makeCode() {
  return crypto.randomInt(0, 1000000).toString().padStart(6, '0');
}

// Make a verification code for a user, save its hash, and email it
async function sendVerification(userId, email) {
  const code = makeCode();
  const codeHash = await bcrypt.hash(code, 10);
  const expires = Date.now() + RESET_TIME;
  db.run('UPDATE users SET verify_hash = ?, verify_expires = ?, verify_attempts = 0 WHERE id = ?',
    [codeHash, expires, userId]);
  try {
    await sendCodeEmail(email, code, 'verify');
  } catch (error) {
    console.error('Could not send the verification email:', error.message);
  }
}

const RESET_TIME = 15 * 60 * 1000; // 15 minutes, in milliseconds
const MAX_TRIES = 5;

app.use(express.static('public'));
app.use(express.urlencoded({ extended: true }));
app.use(session({
    secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false
}));

// Make the logged-in username available to every page (used in the top bar)
app.use((req, res, next) => {
  res.locals.username = req.session.username;
  res.locals.needsVerify = req.session.needsVerify;
  res.locals.userEmail = req.session.email;
  next();
});

function requireLogin(req, res, next) {
  if (!req.session.userId) {
    return res.redirect('/login');
  }
  next();
}

function isStrongPassword(pw) {
  if (pw.length < 8) return false;
  if (!/[A-Z]/.test(pw)) return false;
  if (!/[a-z]/.test(pw)) return false;
  if (!/[0-9]/.test(pw)) return false;
  if (!/[^A-Za-z0-9]/.test(pw)) return false;
  return true;
}

// Decide which section a file belongs in.
// We check the file's extension (the part after the dot, like .docx) first,
// because browsers don't always send a correct type for every kind of file.
const PHOTO_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif', '.bmp', '.svg'];
const DOCUMENT_EXTENSIONS = [
  '.pdf', '.doc', '.docx', '.txt', '.rtf', '.odt', '.pages', '.md',
  '.xls', '.xlsx', '.csv', '.ods', '.numbers',
  '.ppt', '.pptx', '.odp', '.key'
];

function getSection(mimetype, filename) {
  const extension = path.extname(filename).toLowerCase();

  if (PHOTO_EXTENSIONS.includes(extension)) return 'photos';
  if (DOCUMENT_EXTENSIONS.includes(extension)) return 'documents';

  // No match by extension, so fall back to the type the browser sent
  if (mimetype.startsWith('image/')) return 'photos';
  if (mimetype === 'application/pdf' || mimetype.startsWith('text/')) return 'documents';

  return 'other';
}

const PASSWORD_RULES = 'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol.';

// The "is this mine?" check, written once and reused below
const MY_FILES = 'folder_id IN (SELECT id FROM folders WHERE user_id = ?)';

app.get('/', requireLogin, (req, res) => {
  db.all('SELECT * FROM folders WHERE user_id = ? AND deleted = 0', [req.session.userId], (err, folders) => {
    db.all('SELECT * FROM files WHERE deleted = 0 AND ' + MY_FILES, [req.session.userId], (err, files) => {
      res.render('index', { folders: folders, files: files });
    });
  });
});

app.post('/upload', requireLogin, upload.single('uploadedFile'), (req, res) => {
  const fileName = req.file.originalname;
  const storedName = req.file.filename;
  const folderId = req.body.folderId;
  const fileSection = getSection(req.file.mimetype, req.file.originalname);

  db.get('SELECT * FROM folders WHERE id = ? AND user_id = ? AND deleted = 0', [folderId, req.session.userId], (err, folder) => {
    if (!folder) {
      fs.unlinkSync(req.file.path);
      return res.status(403).send('Not your folder');
    }
    if (folder.section !== fileSection) {
      fs.unlinkSync(req.file.path);
      return res.status(400).send('Wrong section: this file belongs in ' + fileSection);
    }

    db.run('INSERT INTO files (name, stored_name, folder_id) VALUES (?, ?, ?)', [fileName, storedName, folderId], () => {
      res.redirect('/');
    });
  });
});

app.post('/folders', requireLogin, (req, res) => {
  const folderName = req.body.folderName.trim();
  const section = req.body.section;
  const userId = req.session.userId;

  if (folderName === '') {
    return res.send('Folder name cannot be empty');
  }

  // Does this user already have a folder with this name in this section?
  // LOWER() makes "School" and "school" count as the same name.
  db.get(
    'SELECT * FROM folders WHERE user_id = ? AND section = ? AND LOWER(name) = LOWER(?) AND deleted = 0',
    [userId, section, folderName],
    (err, existing) => {
      if (existing) {
        return res.send('You already have a folder called "' + folderName + '" in this section');
      }

      db.run('INSERT INTO folders (name, section, user_id) VALUES (?, ?, ?)', [folderName, section, userId], () => {
        res.redirect('/');
      });
    }
  );
});

app.post('/folders/:id/delete', requireLogin, (req, res) => {
  const folderId = req.params.id;
  const userId = req.session.userId;

  // 1. Make sure the folder belongs to this user
  db.get('SELECT * FROM folders WHERE id = ? AND user_id = ? AND deleted = 0', [folderId, userId], (err, folder) => {
    if (!folder) {
      return res.status(404).send('Folder not found');
    }

    // 2. Move every file in it to the Trash, then the folder itself
    db.run('UPDATE files SET deleted = 1 WHERE folder_id = ?', [folderId], () => {
      db.run('UPDATE folders SET deleted = 1 WHERE id = ?', [folderId], () => {
        res.redirect('/');
      });
    });
  });
});

// Bring a trashed folder back. If a folder with the same name was made in the
// meantime, add " (restored)" to the name so there are no duplicates.
function restoreFolder(folderId, userId, done) {
  db.get('SELECT * FROM folders WHERE id = ? AND user_id = ?', [folderId, userId], (err, folder) => {
    if (!folder || folder.deleted === 0) return done();

    db.get(
      'SELECT * FROM folders WHERE user_id = ? AND section = ? AND LOWER(name) = LOWER(?) AND deleted = 0',
      [userId, folder.section, folder.name],
      (err, clash) => {
        const newName = clash ? folder.name + ' (restored)' : folder.name;
        db.run('UPDATE folders SET deleted = 0, name = ? WHERE id = ?', [newName, folderId], () => done());
      }
    );
  });
}

app.post('/folders/:id/restore', requireLogin, (req, res) => {
  const folderId = req.params.id;
  const userId = req.session.userId;

  restoreFolder(folderId, userId, () => {
    db.run('UPDATE files SET deleted = 0 WHERE ' + MY_FILES + ' AND folder_id = ?', [userId, folderId], () => {
      res.redirect('/trash');
    });
  });
});

app.get('/download/:id', requireLogin, (req, res) => {
  const fileId = req.params.id;

  db.get('SELECT * FROM files WHERE id = ? AND ' + MY_FILES, [fileId, req.session.userId], (err, file) => {
    if (!file) {
      return res.status(404).send('File not found');
    }
    res.download(path.join(UPLOAD_DIR, file.stored_name), file.name);
  });
});

// ---------- View a file in the browser (no download) ----------
// Only types the browser can show safely. HTML and SVG files are left out on purpose:
// they can contain JavaScript, which would run on StorageBin's own pages (an XSS attack).
const VIEWABLE = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4'
};

// Share the list with every page, so the templates know when to show a "View" button
app.locals.viewableExtensions = Object.keys(VIEWABLE);

app.get('/view/:id', requireLogin, (req, res) => {
  const fileId = req.params.id;

  db.get('SELECT * FROM files WHERE id = ? AND ' + MY_FILES, [fileId, req.session.userId], (err, file) => {
    if (!file) {
      return res.status(404).send('File not found');
    }

    const type = VIEWABLE[path.extname(file.name).toLowerCase()];
    if (!type) {
      // Can't be shown safely in the browser, so download it instead
      return res.redirect('/download/' + file.id);
    }

    res.set({
      'Content-Type': type,
      // "inline" = show it in the browser, instead of "attachment" = download it
      'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(file.name),
      // Tell the browser to trust our Content-Type and never guess a different one
      'X-Content-Type-Options': 'nosniff'
    });
    // sendFile needs a full path, so resolve() turns "uploads/..." into one
    res.sendFile(path.resolve(UPLOAD_DIR, file.stored_name));
  });
});

app.post('/trash/:id', requireLogin, (req, res) => {
  const fileId = req.params.id;
  db.run('UPDATE files SET deleted = 1 WHERE id = ? AND ' + MY_FILES, [fileId, req.session.userId], () => {
    res.redirect('/');
  });
});

app.get('/trash', requireLogin, (req, res) => {
  db.all('SELECT * FROM folders WHERE user_id = ? AND deleted = 1', [req.session.userId], (err, folders) => {
    db.all('SELECT * FROM files WHERE deleted = 1 AND ' + MY_FILES, [req.session.userId], (err, files) => {
      res.render('trash', { folders: folders, files: files });
    });
  });
});

app.post('/restore/:id', requireLogin, (req, res) => {
  const fileId = req.params.id;
  const userId = req.session.userId;

  db.get('SELECT * FROM files WHERE id = ? AND ' + MY_FILES, [fileId, userId], (err, file) => {
    if (!file) {
      return res.status(404).send('File not found');
    }

    // If the file's folder is in the Trash too, bring the folder back first,
    // or the restored file would have nowhere to show up.
    restoreFolder(file.folder_id, userId, () => {
      db.run('UPDATE files SET deleted = 0 WHERE id = ?', [fileId], () => {
        res.redirect('/trash');
      });
    });
  });
});

app.post('/empty-trash', requireLogin, (req, res) => {
  db.all('SELECT * FROM files WHERE deleted = 1 AND ' + MY_FILES, [req.session.userId], (err, files) => {
    files.forEach(file => {
      const filePath = path.join(UPLOAD_DIR, file.stored_name);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    });

    db.run('DELETE FROM files WHERE deleted = 1 AND ' + MY_FILES, [req.session.userId], () => {
      // Now remove trashed folders that have no files left in them
      db.run(
        'DELETE FROM folders WHERE user_id = ? AND deleted = 1 AND id NOT IN (SELECT folder_id FROM files)',
        [req.session.userId],
        () => {
          res.redirect('/trash');
        }
      );
    });
  });
});

app.get('/signup', (req, res) => {
  res.render('signup');
});

app.post('/signup', async (req, res) => {
  if (!isStrongPassword(req.body.password)) {
    return res.send(PASSWORD_RULES);
  }

  const username = req.body.username;
  const email = req.body.email.trim().toLowerCase(); // so "Dad@Gmail.com" and "dad@gmail.com" match
  if (!email.includes('@')) {
    return res.send('Please enter a valid email address');
  }
  const passwordHash = await bcrypt.hash(req.body.password, 10);

  const recoveryCode = crypto.randomBytes(4).toString('hex').toUpperCase();
  const recoveryHash = await bcrypt.hash(recoveryCode, 10);

  // A regular function (not an arrow) so we can use this.lastID: the new user's id
  db.run('INSERT INTO users (username, email, password_hash, recovery_hash) VALUES (?, ?, ?, ?)', [username, email, passwordHash, recoveryHash], async function (err) {
    if (err) {
      return res.send('That username or email is already being used');
    }
    await sendVerification(this.lastID, email);
    res.render('recovery', { code: recoveryCode, email: email });
  });
});

app.get('/login', (req, res) => {
  res.render('login');
});

app.post('/login', (req, res) => {
  // req.body can be missing, and a field can be missing or not plain text
  // (like a list), so only accept real text before doing anything with it.
  const body = req.body || {};
  const username = typeof body.username === 'string' ? body.username : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (username === '' || password === '') {
    return res.send('Please enter your username and password');
  }

  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => {
    // This code runs later, inside a database callback, where Express can't catch
    // errors for us. An uncaught error here would crash the whole app, so catch it.
    try {
      if (err) throw err;
      if (!user) {
        return res.send('Wrong username or password');
      }

      const match = await bcrypt.compare(password, user.password_hash);
      if (!match) {
        return res.send('Wrong username or password');
      }

      req.session.userId = user.id;
      req.session.username = user.username;
      req.session.email = user.email;
      req.session.needsVerify = Boolean(user.email) && !user.email_verified;
      res.redirect('/');
    } catch (error) {
      console.error('Login failed:', error.message);
      res.status(500).send('Something went wrong. Please try again.');
    }
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

app.get('/recover', (req, res) => {
  res.render('recover');
});

app.post('/recover', (req, res) => {
  if (!isStrongPassword(req.body.newPassword)) {
    return res.send(PASSWORD_RULES);
  }

  const username = req.body.username;
  const code = req.body.code.trim().toUpperCase();

  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => {
    if (!user) {
      return res.send('Wrong username or recovery code');
    }

    const match = await bcrypt.compare(code, user.recovery_hash);
    if (!match) {
      return res.send('Wrong username or recovery code');
    }

    const newHash = await bcrypt.hash(req.body.newPassword, 10);
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, user.id], () => {
      res.redirect('/login');
    });
  });
});

// ---------- Verify email ----------
app.get('/verify', (req, res) => {
  res.render('verify', { email: req.query.email || req.session.email || '', notice: null });
});

app.post('/verify', (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const code = (req.body.code || '').trim();
  const expired = 'That code is wrong or has expired. Send yourself a new one from the verify page.';

  db.get('SELECT * FROM users WHERE email = ?', [email], async (err, user) => {
    if (!user || !user.verify_hash || Date.now() > user.verify_expires) {
      return res.send(expired);
    }
    if (user.verify_attempts >= MAX_TRIES) {
      return res.send('Too many wrong tries. Please send yourself a new code.');
    }

    const match = await bcrypt.compare(code, user.verify_hash);
    if (!match) {
      db.run('UPDATE users SET verify_attempts = verify_attempts + 1 WHERE id = ?', [user.id], () => {
        const left = MAX_TRIES - (user.verify_attempts + 1);
        res.send('Wrong code. You have ' + left + ' ' + (left === 1 ? 'try' : 'tries') + ' left.');
      });
      return;
    }

    // Correct: mark the email as verified and erase the code
    db.run('UPDATE users SET email_verified = 1, verify_hash = NULL, verify_expires = NULL, verify_attempts = 0 WHERE id = ?',
      [user.id], () => {
        if (req.session.userId === user.id) {
          req.session.needsVerify = false; // hide the banner right away
        }
        res.render('verify', { email: email, notice: null, done: true });
      });
  });
});

app.post('/verify/resend', (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const notice = 'If that email needs verifying, we sent it a new code. It expires in 15 minutes.';

  db.get('SELECT * FROM users WHERE email = ? AND email_verified = 0', [email], async (err, user) => {
    if (!user) {
      return res.render('verify', { email: email, notice: notice });
    }
    // At most one email per minute
    const sentAt = user.verify_expires ? user.verify_expires - RESET_TIME : 0;
    if (Date.now() - sentAt >= 60 * 1000) {
      await sendVerification(user.id, email);
    }
    res.render('verify', { email: email, notice: notice });
  });
});

// ---------- Forgot password: step 1, email me a code ----------
app.get('/forgot', (req, res) => {
  res.render('forgot');
});

app.post('/forgot', (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  // Same message whether or not the email exists, so nobody can use this form
  // to find out who has an account.
  const notice = 'If that email has a StorageBin account, we sent it a 6-digit code. It expires in 15 minutes.';

  // Only VERIFIED emails can receive reset codes
  db.get('SELECT * FROM users WHERE email = ? AND email_verified = 1', [email], async (err, user) => {
    if (!user) {
      return res.render('reset', { email: email, notice: notice });
    }

    // Don't send another email if one went out less than a minute ago
    const sentAt = user.reset_expires ? user.reset_expires - RESET_TIME : 0;
    if (Date.now() - sentAt < 60 * 1000) {
      return res.render('reset', { email: email, notice: notice });
    }

    // A random 6-digit code, like 048213 (padStart keeps the leading zeros)
    const code = makeCode();
    const codeHash = await bcrypt.hash(code, 10);
    const expires = Date.now() + RESET_TIME;

    db.run('UPDATE users SET reset_hash = ?, reset_expires = ?, reset_attempts = 0 WHERE id = ?',
      [codeHash, expires, user.id], async () => {
        try {
          await sendCodeEmail(email, code, 'reset');
        } catch (error) {
          console.error('Could not send the reset email:', error.message);
        }
        res.render('reset', { email: email, notice: notice });
      });
  });
});

// ---------- Forgot password: step 2, enter the code + new password ----------
app.get('/reset', (req, res) => {
  res.render('reset', { email: req.query.email || '', notice: null });
});

app.post('/reset', (req, res) => {
  if (!isStrongPassword(req.body.newPassword)) {
    return res.send(PASSWORD_RULES);
  }

  const email = (req.body.email || '').trim().toLowerCase();
  const code = (req.body.code || '').trim();
  const expired = 'That code is wrong or has expired. Please request a new one.';

  db.get('SELECT * FROM users WHERE email = ?', [email], async (err, user) => {
    // No user, no code requested, or the 15 minutes are up
    if (!user || !user.email_verified || !user.reset_hash || Date.now() > user.reset_expires) {
      return res.send(expired);
    }

    // Too many wrong guesses: they have to request a fresh code
    if (user.reset_attempts >= MAX_TRIES) {
      return res.send('Too many wrong tries. Please request a new code.');
    }

    const match = await bcrypt.compare(code, user.reset_hash);
    if (!match) {
      db.run('UPDATE users SET reset_attempts = reset_attempts + 1 WHERE id = ?', [user.id], () => {
        const left = MAX_TRIES - (user.reset_attempts + 1);
        res.send('Wrong code. You have ' + left + ' ' + (left === 1 ? 'try' : 'tries') + ' left.');
      });
      return;
    }

    // Correct! Save the new password and erase the code so it can't be used again
    const newHash = await bcrypt.hash(req.body.newPassword, 10);
    db.run('UPDATE users SET password_hash = ?, reset_hash = NULL, reset_expires = NULL, reset_attempts = 0 WHERE id = ?',
      [newHash, user.id], () => {
        res.redirect('/login');
      });
  });
});

// app.listen() gives back the web server, so we keep it in a variable to change its settings
const server = app.listen(3000, () => {
  console.log('StorageBin running on port 3000');
});

// Node cuts off any request that takes longer than 5 minutes. Big files over Wi-Fi
// can take longer than that to upload, so allow up to 2 hours instead.
server.requestTimeout = 2 * 60 * 60 * 1000; // 2 hours, in milliseconds
