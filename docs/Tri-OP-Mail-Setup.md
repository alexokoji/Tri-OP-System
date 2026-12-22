# Mail in Tri-OP: setting it up

Mail lets staff read and send from the company email addresses without leaving Tri-OP. It uses the same mail server your hosting gives you for triconna.com.

## One time: the mail server (Admin)
**Mail → Mailboxes & Server → Edit mail server.** Enter the names your hosting gives for the mail:

| | Usually |
|---|---|
| Outgoing (SMTP) server | `mail.triconna.com`, port **465** with Secure on (or **587** with Secure off) |
| Incoming (IMAP) server | `mail.triconna.com`, port **993** with Secure on |

## For each email address
1. Create the address on your hosting first (cPanel or the host's own mail screen) and note its password.
2. **Mail → Mailboxes & Server → Add Mailbox.** Enter the address, the name shown to people who get your emails, the password and a signature.
3. Choose **who can read and send** and **who can only read**.
4. Click **Test connection**. Two ticks mean it works. A red line says what to fix (wrong password, wrong server name or port).

A mailbox on a different provider (for example Gmail) can have its own servers: tick "This mailbox uses a different mail server".

## Day to day
* **Mail** shows the inbox, Starred, Sent, Drafts and Bin for each mailbox you were given. New mail is fetched every two minutes (or press *Check for new mail*), and people on the mailbox get a notification.
* **Write**, Reply, Reply all and Forward send from the chosen mailbox with its signature. A template can be picked to fill the subject and message. Files up to 10 MB in all can be attached.
* If the mail server refuses a message, what was written is kept in Drafts with the reason.
* **Templates:** an administrator keeps the list. `{{name}}` is filled with the first name from the To line; `{{sender_name}}`, `{{company}}` and `{{date}}` are filled automatically.

## Good to know
* Passwords are stored encrypted and are never shown again. Changing a password is done by typing a new one.
* Being an administrator does not open anyone's mailbox. Only people added to a mailbox can read it. Adding or removing people, sending and every change to a mailbox is in the audit trail.
* Mail sent from here appears in Tri-OP's Sent. Mail sent from the host's own webmail does not appear in Tri-OP's Sent.
* Pictures inside received emails are hidden until you choose to show them.
