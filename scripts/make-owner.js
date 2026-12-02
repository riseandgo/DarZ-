// Promote an EXISTING customer account to owner, or create a new owner, from the server computer.
// Usage:  node scripts/make-owner.js you@example.com            (promote existing account)
//         node scripts/make-owner.js you@example.com "Your Name" "a-long-password"   (create new owner)
const { db } = require("../src/db");
const { hashPassword } = require("../src/auth");
const [email, name, password] = process.argv.slice(2);
if (!email) { console.log('Usage: node scripts/make-owner.js you@example.com ["Your Name" "password-12+chars"]'); process.exit(1); }
const e = email.trim().toLowerCase();
const row = db.prepare("SELECT id,role FROM users WHERE email = ?").get(e);
if (row) {
  if (row.role === "owner") return console.log("That account is already an owner.");
  db.prepare("UPDATE users SET role='owner' WHERE id = ?").run(row.id);
  console.log(`${e} is now an owner. Sign out and in again on the website.`);
} else {
  if (!name || !password || password.length < 12) { console.log("No account with that email. To create one, add a name and a password of at least 12 characters."); process.exit(1); }
  db.prepare("INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,'owner')").run(name, e, hashPassword(password));
  console.log(`Owner account created for ${e}.`);
}
