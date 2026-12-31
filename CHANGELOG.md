# Changelog

## 1.26.4 (2026-12-31)

1.26.4 lets you move folders by dragging them, delete a folder with everything in it and take it back, change single colours of a theme, and set your own picture. Behind the Legacy Proxy, a guest's answer and an organizer's changes go into your calendar with one click in the message. Many bugs in filters, contacts, drafts and sign-in are fixed.

1.26.4 is also a security release. With a shared mailbox or several accounts, an action could hit a message in the wrong mailbox, and editing a draft could even delete a message of another account for good. The fixes are rated medium, and we don't know of anyone who was affected. Please update soon, and read **After you update** below.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Before you update

- **Themes**: Nord, Catppuccin, Solarized and Roundcube Elastic are no longer built in. They are in the extension directory. Whoever uses one sees Default until an administrator installs it under **Admin > Marketplace**, and then gets it back with their own colours. If your policy forces one of them, install it right after the update: until then people see Default and can pick another theme. Without access to the directory, install the theme from its file. In Lite, add its files to `themes.json` (#2624, #2628)
- **Folders**: Deleting a folder now moves it to the Trash, together with its subfolders. Until now a folder with subfolders couldn't be deleted, and one without them was gone for good. Where the Trash can't hold folders, such as Gmail behind the Legacy Proxy, and for a shared folder that you may delete but not rename, a folder is still deleted for good, after a question that says so
- **Policy**: Tabs can be locked or set as the default. If you lock **Interface layout** to keep people off Tabs, lock **Tabs** as well
- **Signatures**: When someone ticks **Embed images in sent messages**, the server fetches pictures that their signature links to, over https from public addresses only, also with `REMOTE_CONTENT_PROXY_URL` set. `NO_THIRD_PARTY_TRAFFIC` switches it off
- **Filters**: Whoever saved a filter in 1.26.1 and skipped 1.26.2 should save once more on the **Filters** page. That removes the second copy of a rule
- **Installer**: On a machine set up with the installer, make sure there is free disk space for a second copy of your data. To update by hand, run `sudo bulwark check` first, wait until `bulwark version` says 1.26.4, and then run `sudo bulwark update`
- **Mail proxy**: If you use the Legacy Proxy, update it to 1.3.3 or [newer](https://github.com/bulwarkmail/legacy-proxy/releases/latest) as well. Coming from 1.3.0 or older, read the first part of the [notes of 1.3.1](https://github.com/bulwarkmail/legacy-proxy/releases/tag/v1.3.1) before you do

### After you update

If you use a shared mailbox and your mail server sometimes answers slowly, look for messages in the wrong place. When you opened another folder while a message was still loading, the message opened there all the same. **Move** could then put one of your own messages into the shared mailbox, where all its members can read it, or a shared message into yours. **Delete**, **Archive** and **Spam** could go to another message in the folder you had just opened. Look into its Trash, Archive and Junk. The message that opens by itself after a delete, archive or move could do the same.

If a folder took long to open, Ctrl+A and Delete right after opening it could still take the messages of the folder you came from. They went to the Trash, so look there if something is missing.

If you use a shared mailbox and have selected all messages with Ctrl+A right after you opened another folder, look there too: what you then deleted, archived or moved could be other messages than the ones you saw, in the folder you had just opened.

If you use a shared mailbox or several accounts, editing a draft could delete another message for good, without a trace in the Trash. A draft in **Drafts** that you never wrote can be a sign of it: it may hold the text of the deleted message. It could happen when you opened a draft right after switching to a folder of another account, or from a link while another account's folder was on screen. It could also happen when you wrote with a shared mailbox's address in a separate message window and reloaded that window before the draft was first saved. It could also happen since 1.26.0 when you pressed **Open** on a quick reply that was saved as a draft of a shared mailbox. Then the text of another message could be in the editor, and in what you sent. If a message is missing and neither the Trash nor the search has it, ask whoever runs your mail server to restore it from a backup.

If **Not spam** in a shared mailbox seemed to do nothing, use it again. One of your own spam messages may have gone back to your inbox instead.

If you reported a whole conversation as spam in the unified inbox, look into the Junk folders of your other accounts too: a message there may have gone along, and Undo didn't bring it back.

On computers that several people use, clear the browser's cookies for Bulwark's address once after the update. If **Sign out of all accounts** failed there earlier, sign-ins can still be in the browser, and signing out again doesn't remove all of them.

The [notes of 1.26.3](https://github.com/bulwarkmail/webmail/releases/tag/1.26.3) say what else to look for. If you come from 1.25.2 or older, read those of [1.22.9](https://github.com/bulwarkmail/webmail/releases/tag/1.22.9) as well.

### Mail

- Folders can be moved by dragging them in the sidebar, with Undo, or with **Move to…** in their menu (#2480, thanks @Davidvanni)
- A folder can be deleted together with its subfolders. Filters that deliver into it are switched off, and Undo brings back both (#2478, thanks @Davidvanni)
- F2 renames the folder that has the focus, in every set of shortcuts (#2482, thanks @Davidvanni)
- **Settings > Reading** has a choice for what comes after deleting, archiving, moving or marking unread: Automatic, back to the list, or the next message (#2325, thanks @l4kr)
- Schedule send and Reschedule go as far ahead as the sending account's server allows, also beyond 7 days (#1897, thanks @l4kr and @GoeppertVB)
- Pictures in an HTML signature go out inside the message, also those linked by web address if you tick **Embed images in sent messages** (#1451, #2060, thanks @remipcomaite, @loxK and @neekonoff)
- Tags can be renamed and recoloured from their menu, and Mountain View has a gear next to Labels (#2329, thanks @Davidvanni)
- The advanced search shows the text of the search bar as "Has the words" (#2548, thanks @mmomjian)
- Sender icons can come from a favicon service of your choice (`FAVICON_UPSTREAM_URL`), for networks where DuckDuckGo can't be reached (#2470, thanks @ibayue)

### Invitations and calendar

- Behind the Legacy Proxy (1.3.1 or later), the message with a guest's answer has **Update event**, which puts the answer and the comment into your event. When the organizer changes a meeting, the message says what is new and updates your event the same way (#2575, #2579). Stalwart does both by itself, as before
- Administrators can choose who sends invitations for a calendar server behind the Legacy Proxy (1.3.1 or later): the proxy, the calendar server, or automatic. Saving a server in the admin console no longer puts that back to automatic (#2577)
- An invitation that names your own domain as its sender counts as internal only when a signed-in user of your mail server sent it. Otherwise Bulwark says that the sender isn't certain (#2573)
- Changes in calendars shared with you show as notifications, like those in your own (#2156, thanks @KhadeerBasha1232 and @chutescarabee7)
- Attendees without busy times show as available when the server shares free/busy (`STALWART_FREE_BUSY_SHARING`, Stalwart 1.3.2 or later) (#2218, thanks @KhadeerBasha1232 and @RichardHeilmann)

### Themes

- The colours of a theme can be changed one by one in **Settings > Appearance**, for light and dark. A settings backup contains them (#2627)
- The last card of the theme list leads to the themes in the extension directory, and takes administrators to the marketplace (#2625)
- For theme authors: filled icons, a composer over the whole area with Send at the bottom left, Settings below the apps, and Select, Quick filter, Options and Refresh with captions above the list. Roundcube Elastic 1.1.0 uses all of it (#2630)

### More that is new

- **Settings**: You can set your own picture under **Settings > Account**. It is stored in your own contact (#1281, thanks @ceeray)
- **Filters**: **Settings > Filters** has a choice of the account whose rules are shown, and a script can be removed (#2134, thanks @KhadeerBasha1232 and @scraane)
- **Files**: Office documents can be edited in a new browser tab, from the file's menu (#2311, thanks @RichardHeilmann)
- **Offline**: Calendar, Contacts and Files open from Mail without a connection, once the offline copy is ready (#2522, thanks @tuandinh0801)
- **Contacts**: Groups can be exported and come back with their members (#2521, #2610)
- **Admin**: Tabs can be set as the default layout or locked, like the other layouts (#2619, thanks @rev2ret and @Davidvanni)

### Security

- **Accounts**: Mail and changes that were never sent are only opened, sent or deleted for the account that made them. What an earlier account with the same name left on the device stays closed and encrypted. A notice says so, and **Settings > Offline** can delete it
- **Accounts**: An account that waits for a new sign-in is only taken over when the server confirms that it is the same one
- **Drafts**: When a plugin that has to work on a draft can't finish, the draft stays in the composer and a message says so
- **Sign-in**: **Sign out of all accounts** also signs you out behind nginx with its default settings, and signing out works when Bulwark is embedded in another site (`COOKIE_SAME_SITE=none`). Until now the sign-in could stay in the browser
- **Sign-in**: Over IPv6, sign-in tries are also counted for the whole network a client comes from, not only for its own part of it
- **Sign-in**: Several people behind one address can sign in at the same moment. Only wrong passwords count towards the limit (#2518, thanks @rev2ret)
- **Mail**: On servers that encrypt new mail on upload, the copy in Sent is stored encrypted too (#2061, thanks @betschki)
- **Encrypted mail**: A decrypted message shows only its own pictures, and its text leaves the screen once the key is locked
- **Plugins**: A build can pin the public keys that plugins from the server have to be signed with (`NEXT_PUBLIC_PLUGIN_SIGNING_KEYS`) (#2063, thanks @betschki)

### Fixes

- **Accounts**: An open page stops trying the old password after it was changed, and says once that you have to sign in again (#2550)
- **Accounts**: You can sign in again to an account that was renamed on the mail server, under its new name, once the server confirms that it is the same mailbox (#2568)
- **Accounts**: After a reload while the mail server or the web server restarts, you no longer have to enter your password again. The sign-in page can still show until the server is back. Then open Bulwark's address again (#2683)
- **Sign-in**: With the sign-in page open in two tabs, the second one no longer calls the right password wrong after you signed in on the first (#2570)
- **Sign-in**: When the mail server takes too long to answer, the message says that it can't be reached, not that an unexpected error occurred (#2637)
- **Sign-in**: With two mail servers on one host, under different ports or paths, every tab stays with the server it signed in at (#2565)
- **Mail**: In the Focused list, Back with a reply open closes the reply. The screen used to freeze until a reload (#2621, thanks @rev2ret and @chutescarabee7)
- **Mail**: Reply all keeps the address of a group you belong to (#2514, thanks @rev2ret), and a reply goes out from the team mailbox also when you are in To and the team is in Cc (#2574, thanks @GainaOctavian)
- **Mail**: **Send now** on an opened scheduled message says that the message was sent, and no longer offers Cancel (#2643)
- **Mail**: A started reply shows under its message on phones, in Bolt and in Mountain View too, and Reply opens it instead of starting a second one (#2538)
- **Mail**: Eight small faults when writing mail are fixed: templates without a second signature, exact send times under two minutes, names of forwarded photos and more (#2517)
- **Mail**: Bulwark tries an upload again when the mail server is busy, and says so when it stays busy (#2516)
- **Mail**: Pictures a mail carries but never shows in its text are listed, and a forward takes them along (#2515)
- **Mail**: A new message that is still empty follows the account you switch to (#2556, thanks @maicardi)
- **Mail**: In full screen and with an open form, each press of Back undoes one step, and full screen has a button to leave it (#2539)
- **Mail**: Conversations and mail in folder tabs fade out when archived, moved or deleted, as other rows do (#2543, thanks @l4kr)
- **Mail**: Accounts behind the mail proxy show a folder's rows before the draft markers arrive (#2244, thanks @vadss)
- **Mail**: A ticket mail with two bookings no longer moves the first one when the second is added (#2323, thanks @RubberDuck-OpenSourceTeam)
- **Mail**: Custom views stay when you switch accounts, and those of signed-out accounts leave the device (#2312, thanks @Balestrino)
- **Mail**: Renaming a tag that is interrupted leaves no message without its tag, and renaming a personal tag keeps the messages of shared mailboxes in its view (#2609, #2614)
- **Mail**: Very large mail with a black page of its own stays readable in dark mode (#2607)
- **Mail**: The unread badge follows folder changes on every page (#2567, thanks @rev2ret)
- **Mail**: With tabs on, merged shared inboxes go away when Unified Mailbox is switched off (#2616, thanks @Davidvanni)
- **Mail**: Opening a message right as the composer closes no longer reads its conversation several times (#2656)
- **Mail**: Text you typed into a quick reply is kept as a draft when you sign out, also when an older draft of the reply turned up meanwhile (#2675)
- **Mail**: Leaving a message while the picture of your signature loads no longer stops the quick reply (#2675)
- **Mail**: **Reply all** also reaches a group that shows up in Cc while the checks before sending still run (#2675)
- **Mail**: When mail comes into a folder just as you delete it for good, nothing of it is deleted, and you are asked again (#2675)
- **Mail**: Undo after moving a folder no longer puts it into the Trash when its old place was moved there meanwhile (#2675)
- **Mail**: A quick reply never removes or replaces a draft of another mailbox (#2678)
- **Mail**: A message that was still loading when you opened another folder no longer opens over that folder's list (#2660)
- **Mail**: When the folder you have open is deleted, by you or by another program, the inbox takes its place. The folder's messages stayed on screen before (#2684)
- **Mail**: While a folder is still loading, nothing can be done to the messages of the one before. Ctrl+A and Delete right after opening a folder could take those to the Trash (#2682)
- **Mail**: A tag opened from the unified inbox shows that tag's messages, and leaving it brings the unified inbox back (#2682)
- **Mail**: When a folder can't be loaded, the list shows the error with **Retry**, and the folder's messages are back once the server answers again. A folder could stay empty until a reload before (#2686)
- **Mail**: Delete, Move, Archive, Star, tags, spam and their Undo stay with the message they were started on, also when you open another folder before they are through. A message dragged onto a folder is the one you picked up (#2692)
- **Mail**: With several accounts, a message dragged onto a folder goes into exactly that folder, also when the folder is listed under another account (#2695)
- **Mail**: Archiving by year or month works at once when the folder for the year or month has to be made first (#2695)
- **Mail**: The attachments shown in the message list belong to the message in that row, also after you opened another folder (#2652)
- **Mail**: A yes to **Delete** or **Archive** covers exactly the messages it was asked about. What you tick while the question is open stays, and the notice and Undo say what happened (#2652)
- **Mail**: A message opened from a link or a notification comes with its own folder, also from a tag, the unified inbox or a running search. Once you have switched accounts it no longer opens (#2697)
- **Mail**: On phones, a linked message opens over an open conversation, and Back goes to its list. After deleting it, the list comes back instead of an empty page (#2697)
- **Mail**: The marked row and the ticks you add from the open message always go by that message (#2697)
- **Mail**: A message you replied to is marked as answered also after Undo and sending again, and when a quick reply goes on as a draft (#2696)
- **Mail**: Saving, sending or discarding a draft removes its old version only when it is that draft. When Bulwark can't tell, the old copy stays in **Drafts** (#2698)
- **Mail**: **Open** on a quick reply that was saved as a draft of a shared mailbox opens it again (#2698)
- **Mail**: A send that was cancelled while Bulwark was offline leaves the draft on the server (#2698)
- **Mail**: With two accounts, the question before sending names the account the message came to, also when you opened the other account's inbox meanwhile (#2687)
- **Mail**: Moving the pointer over the message list no longer downloads the messages it passes, so a message opens faster on slow connections (#2681)
- **Mail**: **Reschedule** changes nothing when the server doesn't tell the old time or the recipients (#2673)
- **Mail**: **Cancel** and **Reschedule** on a scheduled message of a shared mailbox act on the message that is open (#2673)
- **Mail**: Ctrl+Shift+Enter opens Schedule send in the composer, and does nothing in a quick reply (#2673)
- **Mail**: When an open message covers the list, as on phones, in narrow windows, in the **Focused list** and in full screen, Delete, Archive and the other keys act on that message. The ticks in the list stay (#2673, #2719, #2728)
- **Mail**: Pinching the list with two fingers zooms it (#2673)
- **Mail**: The mail list on screen always stays that of its own account (#2729)
- **Mail**: Before Bulwark deletes messages for good, it asks the server where they are. What was moved stays, and a notice says so. This needs a connection. Shift+Delete still deletes a message wherever it is (#2719, #2729, #2731)
- **Mail**: Reporting a conversation as spam in the unified inbox covers only its own account, and Undo puts each message back into its folder (#2719)
- **Mail**: **Mark all folders as read** marks the folders of the account you are looking at (#2719)
- **Mail**: A link to a folder of another account opens that folder, also when the account's folders are still loading (#2719)
- **Mail**: A renamed tag shows its new name at once in the list and in the open message (#2724)
- **Encrypted mail**: Once a plugin has decrypted a message, the files inside it are listed instead of `encrypted.asc` or `smime.p7m`, together with files that were sent next to the encrypted part. Conversations list them too (#2640, #2719)
- **Filters**: Comments written by hand in a filter script stay where they are on save (#2511, thanks @tuandinh0801)
- **Filters**: Saving or resetting the raw script asks before an automatic reply is switched off, and every page picks the same filter script (#2512)
- **Filters**: The editor for the raw script keeps its text when the window gets as narrow as a phone, and its line numbers follow wrapped lines (#2513, thanks @tuandinh0801)
- **Filters**: A rule whose script was edited by hand opens in the script editor, and saving no longer puts the old condition back (#2677)
- **Filters**: A script that is switched on runs as it was written, with its rules in their order (#2677)
- **Filters**: Rules on existing mail leave messages in folders inside the Trash alone (#2675)
- **Filters**: **Out of office** also stops when the reply comes from the script of an earlier Stalwart version, and Filters opens again when the reply has no subject (#2677)
- **Calendar**: Changing the colour or time of an invitation no longer makes you its organizer (#1873, thanks @jothoma1)
- **Calendar**: An event that ends at midnight stays on its own day, and the Persian calendar has its day numbers in the week and day view (#2563, #2562, thanks @alirexha)
- **Calendar**: A series keeps its length over the clock change, also when you make it from an event on that night, links open the view they name, and a shared calendar is named in the event form (#2520, #2608, #2721)
- **Calendar**: Find a time names the organizer when it couldn't check their calendar, and a mail with two dates for one booking changes the right event (#2613)
- **Calendar**: Changing only your own reminder or the colour of one date of a series no longer sends the guests an update (#2668)
- **Calendar**: When you drag a series and choose "This and following", the guests are kept even if nobody has answered yet (#2671)
- **Calendar**: In a calendar where you may only answer, you can answer a single date of a series, and a moved date keeps its time and title (#2667, #2721)
- **Calendar**: An invitation shows the right organizer, on a single date of a series too (#2669)
- **Calendar**: With several logins open, the answer to an invitation goes out from the login the invitation was sent to (#2674)
- **Calendar**: **Save without telling** saves only the change. An event deleted offline after it stays in the list until you decide (#2674)
- **Calendar**: Moving an event to a calendar of another account says that it isn't possible (#2680, #2721)
- **Calendar**: The answer to an invitation goes to the meeting on screen, also when two accounts have an invitation open one after the other (#2721)
- **Calendar**: Calendars load on servers that allow only one or two calls per request (#2721)
- **Contacts**: An import says what it left out, also when it is interrupted (#2566, thanks @rev2ret). Repeating it adds only what is missing, and groups that share a name stay apart (#2576, #2613)
- **Contacts**: vCard files keep house numbers, PO boxes, own phone types and the user names of online services (#2521)
- **Contacts**: New contacts have a complete name, a type and a version, so iCloud and other strict servers accept them (#2578, #2484, thanks @pro01-dev, @HIY-BLN, @jay23606 and @Barbers)
- **Contacts**: **Possible duplicates** no longer lists colleagues who only share a fax or a company number (#2679)
- **Contacts**: vCard 2.1 files keep umlauts and other letters in names and notes (#2722)
- **Files**: **Empty trash** works when another program marked the trash folder itself (#2666)
- **Notifications**: The question about notifications has a place of its own in the page and covers nothing (#2536)
- **Notifications**: Calendar and sharing notifications that arrive while the bell is loading appear at once (#2613)
- **Notifications**: **Delete** on a desktop notification moves the message to the Trash, also with **Delete permanently** set (#2719)
- **Offline**: With offline mode on, a page in Chrome and other Chromium browsers no longer stays on its loading skeleton now and then (#2648)
- **Offline**: A tab that is still loading keeps the files of its version while another tab brings in a new one, and the Tasks page opens without the network (#2658)
- **Offline**: When the connection breaks while a scheduled message goes out, it stays in the outbox if it may have been cancelled on another device, and you decide whether to send it
- **Interface**: Menus and drawers in Calendar, Contacts and Mountain View close when they should, and dates, names and create buttons stay readable in narrow windows (#2535, #2537)
- **Settings**: The folder picker for the unified lists works after an account switch and ticks what the lists show (#2289, thanks @maxwowpow)
- **Settings**: Importing a file without settings is refused, a changed folder icon shows in the folder list, and turning on the app lock stays on its page (#2524, thanks @jay23606)
- **Languages**: Texts that were still in English are translated in every language, and misleading ones are corrected (#2725)
- **App lock**: The app starts when the lock's code can't be loaded and no lock is set, instead of staying on its loading skeleton (#2659)
- **Plugins**: A plugin page that loads its content first is no longer blank when you come back to it (#2523)
- **Plugins**: Plugins and the search get the address of guests from other calendar programs (#2670)
- **Backup**: When a restore can't be finished, for example because the disk is full, the data from before stays. Until now it could be lost, also when a failed update went back by itself. A restore needs room for the old and the new data at the same time now, and is refused without it (#2736)
- **Admin**: Importing a policy file keeps unsaved changes, and a plugin that is held back says so (#2527, thanks @jay23606)
- **Admin**: The admin tab also closes when its account signs out in the moment it opens (#2564)
- **Admin**: After an update, the admin console says when the old build is still running (#2662)
- **Lite**: The server field on the sign-in page starts with the configured server (#2526, thanks @jay23606)
- **Lite**: A sign-in at a mail server that doesn't answer ends after 30 seconds with a message, and you can cancel it before that (#2637, thanks @tuandinh0801)
- Bulwark is built on Next.js 16.5.3

## 1.26.3 (2026-12-29)

1.26.3 is a security release, and it makes Bulwark work with Stalwart 1.4.0. The security fix is rated medium: with a shared mailbox, some actions could hit a message in the wrong mailbox. We don't know of anyone who was affected. Please update soon.

If you plan to move your mail server to Stalwart 1.4.0, update Bulwark first. It works with Stalwart 1.0.3 to 1.3 as before.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### After you update

If you use a shared mailbox, and you have limited a search to one of its folders with **Search in** since 1.9.0, look for messages in the wrong place:

- **Move** on a result could put one of your own messages into the shared mailbox, where all its members can read it. Look through the folders you moved results to
- **Delete** on a result could put one of your own messages into your Trash. Look there before you empty it
- The same could happen the other way round, with the shared mailbox open and the search limited to a folder of yours

If you have used **File in folder** on a reply since 1.21.3, and opened a folder of another account before the reply had gone out, another message may have been filed instead. Look through the folders you filed replies to.

If your server already ran Stalwart 1.4.0 with an earlier Bulwark, look at your meetings with guests from that time:

- **Meetings from other programs that you edited or imported**: Optional guests, chairs and guests who are only informed may be required now. Set the optional ones again in Bulwark, the others in the program the meeting is from
- **Meetings you made in Bulwark**: Optional guests still look optional, but other programs see them as required. Set them to required and save, then set them to optional again and save

### Security

- **Search**: Opening, moving, deleting or answering a result acts on the message that was found, also when the search is limited to a folder of another account
- **Mail**: **File in folder** on a reply files the message you answered, also when you open another folder before the reply has gone out

### Fixes

- **Mail**: A yes to "Delete this message forever?" acts only on the message it was asked about. It could hit another one when you opened a different folder first, and then one in a shared mailbox was deleted (#2652)
- **Mail**: **Delete** in a message's own window or tab moves the message to the Trash again. Since 1.26.0 it offered only to delete it for good (#2655)
- **Mail**: With a message open in its own window, a new tab or a reload could show an inbox with only that message, or without the newest one (#2651)
- **Calendar**: On Stalwart 1.4.0, you can again create meetings with guests in a calendar somebody shared with you, and answer invitations for its owner (#2547, thanks @sanitz)
- **Calendar**: On Stalwart 1.4.0, optional guests, chairs and guests who are only informed keep their role when you edit, import or export a meeting. Other calendar programs see again who is optional (#2547, thanks @sanitz)
- **Calendar**: On Stalwart 1.4.0, an invitation shows again how many people are invited and whether you are optional, and an .ics file without a method has its answer buttons (#2547)
- **Calendar**: Changing only the reminder or the colour of a meeting no longer sends the guests an update. On a single date of a series it still can (#2547)
- **Files**: On Stalwart 1.4.0, files and folders whose names a Mac wrote with an umlaut can be uploaded, renamed and copied, and a name the server reserves, such as `con.txt`, is adjusted again (#2547)
- **Files**: On Stalwart 1.4.0, **Empty trash** no longer stops at a folder that another program marked. The rest goes, and the message names the folder that stayed (#2547)
- **Mail**: Saving an attachment from a shared mailbox to Files, and reporting a message there as phishing, work (#2644)

## 1.26.2 (2026-12-28)

1.26.2 is a security release. It is 1.26.1 with one security fix, rated medium, and repairs for two faults that came with 1.26.1. We don't know of anyone using the hole. Please update soon.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### After you update

- **Filters**: If you saved your filters in 1.26.1, open the Filters page and save once more
- **Sign-in through a provider**: If your user name at the mail server isn't your address, connect your plugin accounts again, save your account list again, and make booking pages and polls again and send the new links. Pages say so where it matters. Old booking links go on working for guests for up to 30 days, but nobody sees what comes in there
- Signing in with a password changes nothing. Admins don't have to do anything

### Security

- **Accounts**: Settings, connected plugin accounts, the backup of the account list, booking pages and polls are kept on Bulwark's server under the name the mail server reports for a sign-in

### Fixes

- **Filters**: A rule that an earlier version wrote in another form is replaced when you save, and no longer runs a second time next to the corrected one. Saving once also removes a copy that 1.26.1 left. Rules you wrote by hand stay (#2582, thanks @ghozty)
- **Mail**: Plain mail keeps its light text in dark mode when a style sheet in the page can't be read, as behind some proxies (#2581, thanks @ghozty)

### Going back to 1.26.1

- It works. People who sign in with a short name and a password don't find their connected plugin accounts there under that name

## 1.26.1 (2026-12-27)

1.26.1 is a security release. It closes several holes of medium severity, and most of them are in 1.25.2 and 1.22.4 as well. We don't know of anyone using them. Please update soon, and read "Before you update" first, because some settings are read differently now.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Before you update

- **On/off settings**: `1`, `yes`, `on`, `TRUE` and a quoted `true` now count as on where only `true` did. With `OAUTH_ONLY` that switches password sign-in off, with `ADMIN_CONFIG_READONLY` it refuses saving in the admin console. `SUB_ADDRESSING_ENABLED=0` now switches it off. `COOKIE_SECURE` still needs exactly `true` and `SHARED_STORE_EXPORT` exactly `1`. Bulwark logs at start how it reads each one
- **Servers people type in**: With `ALLOW_CUSTOM_JMAP_ENDPOINT` on, people signed in only at a server you didn't configure no longer get your plugins, themes, company calendars, organisation settings, translation or version details. Add the server to `JMAP_SERVERS` to give them back
- **Mail proxy**: With the mail proxy as the mail server, only listed admin accounts open the admin console by mail sign-in. Admin groups and delegated access on that server no longer count
- **Sign-in limit**: An IPv6 network (/64) counts as one client. If an office gets held, put its prefix into `LOGIN_RATE_LIMIT_ALLOWLIST`
- **Admin console**: An admin whose sign-in the mail server no longer accepts is signed out within minutes. An identity provider that is down for more than 5 minutes can do the same
- **Installer**: With the GitHub CLI installed, the machine has to be able to fetch the keys that check the signature. A data folder with a huge sparse file doesn't update until the file is gone
- **Host**: A login account with the user number 1001 can still reach the updater's folders while the webmail runs. Don't give that number to people you don't trust
- **Plugins**: Look at **Forwards mail to** once for each plugin that may forward mail. Saved addresses stay
- **Several accounts**: If an account has shown another account's mail before, sign out of it once and sign in again. The update stops new mix-ups, but doesn't repair an old one
- **Open windows**: A window that is still open from 1.25.2 is protected by the account checks only after a reload

### Security

- **Mail**: A specially built mail can no longer freeze the tab in dark mode. Large or unusual mails open much faster
- **Mail**: A sender's styles can't cover a mailing list's footer or a gateway's warning line, and a sender's name can't show another address written with look-alike dots
- **Mail**: A recipient whose name is another email address is shown by their real address
- **Mail**: A signed message says so when only its plain-text or only its formatted version is covered by the signature
- **Sign-in**: The limit on sign-in tries counts an IPv6 network (/64) as one client
- **Sign-in**: Visitors who aren't signed in no longer get settings the sign-in page has no use for, and the desktop app's browser sign-in takes no password for a server that is only for extra accounts
- **Accounts**: At the start, Bulwark checks that a saved sign-in belongs to its account. With several accounts in one browser, another account's mailbox could open under the name of the selected one
- **Accounts**: What one mail server reports can no longer affect the other accounts in the same window
- **Accounts**: Settings no longer stay on a shared account after switching accounts
- **Accounts**: With several windows open, a window whose account was signed out elsewhere closes that account
- **Accounts**: Signing out and the app lock also remove remembered senders, shared accounts and unsent text of message windows from the browser, and signing out while the sign-in is being renewed no longer brings the account back
- **Admin**: An admin session opened through a mail account ends within minutes when the mail server stops accepting its sign-in
- **Plugins**: A plugin's request for a permission, an account or forwarding mail starts on Cancel and takes an answer only after it has been in view for half a second
- **Plugins**: A link in a plugin's answer shows which site it leads to when its text says something else
- **PDFs**: Links are checked like links in mail, and stay off in a message reported as phishing, also in a tab or window of their own
- **Contacts**: A contact's calendar and service addresses are links only when they are web or mail addresses
- **Files**: Saving several attachments or a folder gives shortcut files a harmless ending, so Windows doesn't open them by itself
- **Offline**: Mail waiting offline is checked against the label rules of the address it is sent from, also when signed or encrypted
- **Lite**: Installed on Stalwart with no third-party traffic, it loads pictures and fonts from its own server only
- **Installer**: The updater's shared folder is more tightly closed to other accounts of the machine, and the setup link no longer shows up in the update log

### Changes

- **Admin**: While the webmail is embedded in another site, the admin console opens in a window of its own. Its tab closes in every window when the account it belongs to signs out
- **Admin**: Before a different licence is installed, Bulwark shows whose it is and asks
- **Files**: Office documents of a message reported as phishing are downloaded instead of opened in the editor
- **Watermark**: With the organisation's watermark on, PDFs have no Print button
- **Installer**: The installer and the Proxmox script stop with a clear reason when the GitHub CLI is installed but can't get the keys to check the signature
- **Updates**: A beta update waits when the age of the running build can't be looked up, and switching the update channel back and forth asks for updates at most once a minute

### Fixes

- **Mail**: The tags above an open message show their names again after a message without tags. They could shrink to a letter
- **Mail**: Printouts keep the organisation's watermark, also for HTML attachments
- **Accounts**: Dragging between windows on different accounts no longer changes an unrelated event, contact or file
- **Accounts**: Files of an account disappear from the screen when it signs out, and a document closes when its account's session ends
- **Firefox**: Closing a document you worked in asks about unsaved changes, and shortcuts go to the pane you clicked
- **Filters**: The filters page lists everything that runs on your mail under "Also in this script", such as parts of plugins and forwards, and lets you remove it. Blocks written by hand or by another app are no longer lost on a save
- **Team mailboxes**: Marking a message in a team's Inbox as a note no longer turns later mail there into notes
- **Import**: Importing a damaged PST or OST file no longer runs the browser tab out of memory
- **Attachments**: Download names from your own template are cleaned in the extension too
- **Plugins**: A plugin's popup shows only once it stands in its place. With a button low in the window it could jump from above it to below
- **Backups**: Backups are faster, no longer fill Docker's logs, and stop with a reason when the data holds huge sparse files

## 1.26.0 (2026-12-26)

1.26.0 brings Tabs: messages, folders, documents and apps open in tabs, two side by side if you like. The setup wizard now also connects mail servers that speak IMAP, such as Dovecot or mailcow. Most questions are asked where you clicked instead of in a popup, and hundreds of bugs in mail, calendar, contacts, files and the admin console are fixed.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Breaking Changes

- **Extension directory**: A directory of your own on a private address works without a further setting only when `EXTENSION_DIRECTORY_URL` names it. For one saved in the admin console, or one that redirects to another private address, set `EXTENSION_DIRECTORY_ALLOW_PRIVATE=true`
- **Installer**: `bulwark uninstall --purge-data` ends with an error when a data volume could not be deleted, and names the volume. It also removes the stopped container that setup took over
- **Policy**: Rules and company calendars for a domain or group apply only to logins at a mail server you configured, and go by the address that server reports instead of the name typed at sign-in
- **Monitoring**: The answer of `/api/ready` no longer contains the machine's name. The detailed health answer now has the running version
- **Plugins**: Of the webmail's own API routes, a plugin can post only to the translation route. Paths of other services beside the webmail work as before

### Tabs

Pro is now called Tabs and is one of three interface layouts in Settings > Appearance, next to Default and "Full width" (called "Search bar on top" until now). If you had Pro on, Tabs is already chosen. The choice counts for this device only.

- **Tabs**: Messages, folders, searches, documents, sidebar apps and plugin pages open in tabs. Double-click a message, or use "Open in new tab" and "Open to the side" in its menu
- **Tabs**: After a reload, the app lock or a narrow window, your tabs come back, and a half-written message continues from its draft
- **Tabs**: A folder in a tab has the same list as Mail, with selection, menus, search and undo, for any account
- **Tabs**: Reopen closed tabs, close all others, or move a tab to the other side or to a new window, by menu or keyboard. "Open in new browser tab" hands a tab to your browser
- **Tabs**: The side panel with calendar, tasks, contacts and plugins is there too (#2006, thanks @chutescarabee7)

### Fewer popups

Most questions no longer open a window over the page. They are asked where you clicked, and much of what can be undone happens at once.

- **Mail**: Several messages are deleted at once, with Undo. "Confirm before deleting several messages" is off now, unless you turned it on yourself or your organisation sets it
- **Mail**: Emptying Spam or Trash asks in the line above the list, and deleting forever asks in the selection bar, the message or its row
- **Folders**: New folders, new names and saved searches are typed in the folder list. Deleting a folder with mail asks once and says how many messages go with it
- **Calendar**: Deleting an event or task asks inside it, also with the Del key or the right-click menu. For a repeating one, the editor has "Change applies to", and the button says what it saves
- **Calendar and Contacts**: A form closed with unsaved input closes at once, and Undo opens it again with everything you typed
- **Contacts**: Deleting asks inside the contact or in its row, and address books and categories are named in the list
- **Files**: Files and folders are named in the list. When a file exists already, the question stands above the list and the page stays usable. Several uploads in one account run one after the other, each into the folder it was started in
- **Filters, templates and settings**: Unsaved filters and templates are asked about in the editor's own buttons, and in Settings and the admin console the row you clicked asks

### One look

- **Tabs**: The top row is as low as the tabs, also in the desktop app, and runs across the whole window. The rail and the side panel start below it at the same height
- **Tabs**: One button in the top row shows and hides the side panel. In its strip a click on an icon opens a view, and a second click closes it
- **Admin console**: With Tabs and with Bolt it opens as a tab, so your other tabs stay
- **PDF**: One viewer everywhere, with zoom, search and the pages from edge to edge. It asks for the password of a protected PDF
- **Sidebars**: Mail, Calendar, Contacts, Files, Settings and the admin console use the same rows, headings and spacing, on the phone too
- **Menus**: A second click on a button closes its menu. The right-click menus of folders, messages, events, contacts and files are shorter, the rest is under "More actions"
- **Conversations**: A reply you started is a row of the conversation, marked "Draft"
- **Themes**: The pictures under Settings > Appearance show what a theme looks like. When you turn on Tabs, Bulwark offers a theme made for them, once
- **Files**: With several accounts, "Always open this account" skips the question. The choice is also under Settings > Files
- **Settings**: The desktop app's connection and zoom are under Settings > Desktop app, and "Sign out of all accounts" is under Settings > Account
- **Settings**: The search above the pages stays in view while the list scrolls, in the admin console too

### IMAP mail servers

- **Setup**: The wizard asks which mail server you have. For one with IMAP, it finds the settings from an email address, tests them with a mailbox and connects the server through the Legacy Proxy (1.2.0 or newer). The login used for the test isn't saved
- **Admin**: Server lists the IMAP mail servers, where you add, change, test and remove them. Before a change signs people out, it says how many, and it asks before the proxy replaces another sign-in server. With several JMAP servers listed, the proxy is added to them
- **Installer**: `--mail-server other` also installs the mail proxy and keeps it up to date. `bulwark rollback --mail-proxy` goes back to its previous version and keeps the data. Existing installs stay as they are
- **Configuration**: If you run the proxy yourself, `LEGACY_PROXY_URL` and `LEGACY_PROXY_TOKEN_FILE` tell Bulwark where it is and which token to use

### Security

- **Mail**: The sender's real address is always visible, and a long name is shortened instead. Every open message of a conversation shows it with its sender warning, and the quick reply says where the reply goes. Subjects, names and file names are shown without characters that hide or reorder text
- **Mail**: When a signature covers only part of a message, such as one a mailing list added a footer to, you see the signed part. A line says so, also on the printout, and "Show all" shows the rest
- **Mail**: Pictures of a trusted sender load by themselves only when no sender check speaks against the address
- **Mail**: With read receipts set to "always send", Bulwark still asks when the receipt would go to anyone but the sender
- **Mail**: A classification label on mail from outside is shown as the sender's own label
- **Calendar**: An event's meeting link opens web addresses and known meeting apps only
- **Plugins**: A plugin's frame reaches other servers only through Bulwark, which checks each request against what the plugin declared. Requests that would run without end are limited
- **App lock**: Searches, file names, templates, calendar subscriptions and plugin notes are encrypted too while the app is locked. The wait after wrong PINs keeps its length when the computer's clock is set back
- **Sign-out**: Signing out of an account ends its sign-ins from other tabs of this browser too. A full sign-out and a device wipe also remove templates, company calendar events and account addresses
- **Device wipe**: A wipe is reported as done only when every step worked. Steps that failed run again when Bulwark next starts, up to three tries in all. After that, the admin's list still shows the wipe as waiting
- **Admin**: An admin session opened through a mail account ends when that account is no longer an admin. Wrong passwords on the password change are limited and logged
- **Server**: Calendar feeds, documents, pictures and synced settings have size limits, and the server refuses more internal addresses when it fetches something for a user
- **Installer**: The installer and the Proxmox script check the release's signature when the GitHub CLI is there

### Changes

- **Setup**: The wizard ends in your mailbox, with the admin console as the second choice
- **Mail**: Hover buttons sit on the last line of a message row, so a click on the subject opens the message (#2461, thanks @l4kr)
- **Mail**: Until a message's remote pictures may load, a sender at news.example.com shows the logo of example.com
- **Mail**: Mail written offline waits for you when your organisation's rules for sending have become stricter meanwhile
- **Policy**: While the organisation's settings can't be loaded, Bulwark says so and keeps downloading, exporting and printing off
- **Settings**: The Spam Siege game is gone

### Features

- **Files**: "Open documents in" in Settings > Files opens documents, PDFs and images in the current view, a tab, a new browser tab or a new window (#2311, thanks @RichardHeilmann)
- **Mail**: The message list can be a table in every layout, with up to 21 columns to move, resize and sort. A new reading pane layout shows the message across the full width, below folders and list
- **Mail**: A plugin can take files that are too large to mail and put them on a file service. The message ends with a list of them, each with a Download button
- **Mail**: Today in the side panel shows a small month, the next events and the open tasks
- **Mail**: "Always trust @domain" loads remote pictures from everyone at a company, its subdomains included. It isn't offered for mailbox providers such as Gmail (#2328, #1981, thanks @rev2ret, @Davidvanni and @AlexD1508)
- **Mail**: "Edit as new" works on received messages too, not only on sent ones (#2327, thanks @rev2ret and @Davidvanni)
- **Mail**: The compose toolbar has a font menu with eight common fonts (#2224, thanks @KhadeerBasha1232 and @pagatino-afk)
- **Mail**: "View source" shows the source in the message's place, with copy and export above it
- **Search**: Ctrl+K opens the same palette in every layout, with commands, folders and the mail of all accounts
- **Filters**: Conditions on From, To and Cc have "address contains", which leaves the display name out (#2227, thanks @remipcomaite)
- **Calendar**: "Count in my availability" in a calendar's menu sets which of its events make you busy for others: all, only those you attend, or none (#1973, thanks @KhadeerBasha1232 and @chutescarabee7)
- **Sharing**: The share dialog says what each role allows
- **App**: A right click opens Bulwark's own menu in every app, and a submenu stays open while the pointer is on its way to it
- **Themes**: A theme can also arrange the window, the message list and the keyboard shortcuts. The theme picker says so first, and your own settings return when you pick another theme
- **Desktop app**: After the first sign-in, it asks for light or dark and the layout. "Recently opened files" in Settings > Privacy & security takes back the permission to see the files you opened on this computer
- **Lite**: "Show Stalwart's spam score" is a setting under Reading (#2315, thanks @abdelrahmanwesamgad and @ZigmundRat)

### For theme authors

- **Layout**: The `layout` block in a theme's manifest sets the arrangement, density, list and keys from a fixed list of values
- **Hooks**: Stable `data-` attributes for stylesheets are listed in `lib/theme-hooks.json`

### For plugin authors

- **Settings**: `api.config.get` fails with an error when the server didn't return the plugin's settings. Before, it returned an empty object
- **Attachments**: An upload hook also gets files over the mail server's size limit and can answer with `links`. `api.composer.addFileLinks` adds links to the message, and `api.upfiles.progress` shows the upload. `onBeforeBlobUpload` gets the `accountId` the message is written from
- **Accounts**: A plugin's dialogs close, as if the user had closed them, when another account becomes active, and the plugin stays in its places after the switch
- **Filters**: `onFiltersLoaded` comes before `onBeforeFiltersSave`, also for `api.sieve.regenerate()`, which now fails when another program changed the script meanwhile

### For administrators

- **Setup**: The wizard checks that your browser reaches the mail server too, and says what to change for CORS, certificates, plain HTTP, a wrong `JMAP_INTERNAL_SERVER_URL` or a Stalwart older than 1.0.3
- **Node.js**: `setup.sh` refuses Node.js 26.0.0 to 26.15.0, which have a serious security hole, and the admin console warns when the server runs on one
- **Policy**: Users get the organisation's policy also when your reverse proxy blocks `/api/admin` for them
- **Policy**: Without a sign-in, `/api/admin/policy` now also says whether notifications leave out sender and subject for everyone (`organisation.devices.pushWithoutContent`). The mobile app needs it before the first sign-in
- **Impersonation**: An account you add while you are in a user's mailbox no longer replaces the sign-in of one of your own accounts
- **Audit log**: Changes to plugin settings, update actions and failed password changes are logged
- **Docker**: The `latest` tag moves only for the newest stable release (#2299, thanks @fazal-bhinder)

### Fixes

- **Mail**: Messages made of several parts show all of them, with photos between the text at their place and in the attachment list. Printing, forwarding, search and "Create event…" use every part too, and a reply quotes all the text
- **Mail**: A new message or quick reply you leave for another page, message, tab or window is saved as a draft, and a discarded draft that you moved out of Trash is kept. From always shows the address the message goes out from, and pictures in a draft you open again arrive in Gmail and Outlook too
- **Mail**: When the server refuses to save a draft, its text waits under "Continue draft", now also after a reload, while you write another message and when you sign out of its account. The bar shows in every layout
- **Mail**: A reply you started shows under its message right after you leave it. It could take ten seconds, and Reply started a second draft meanwhile
- **Mail**: Discard after a failed save drops only what the server doesn't have. A draft that was saved before stays in Drafts. It used to be deleted too, without a word
- **Mail**: A message is never sent without a file that failed to upload. Pressing Send a second time used to send it anyway. A waiting Send also stops when a plugin leaves the file out
- **Offline**: Mail kept on this device opens on the first start after an update too when the app lock is on. It used to stay closed until a reload. "This needs a connection" no longer shows for a message that is safe in the outbox
- **Lite**: With Stalwart 1.3, you stay signed in after a reload
- **Mail**: The message count of a conversation and your reply in it show at once after sending (#2307, thanks @rev2ret and @deno)
- **Mail**: Backspace while composing Japanese text deletes the last character instead of committing the word (#2319, thanks @MAmmaadTehseen and @ktfs)
- **Mail**: The later messages of a conversation follow the open one without a gap, and folding a message folds its plugin footer too (#2308, thanks @dealerweb)
- **Mail**: The External notice in the composer lines up with the fields, and HTML in a personal template is shown formatted (#2459, #2318, thanks @rev2ret and @kuyacarlo)
- **Mail**: Stars, tags, read marks and Undo change only the message they were used on when several accounts share one list. The unified inbox says which accounts could not be loaded and offers to try again
- **Mail**: Undoing a spam report also removes the spam mark, and "Not spam" can be used again after it failed. Archive uses the folder the server marks as the archive, not one that is only named Archive
- **Mail**: A search by date covers whole days in your time zone
- **Mail**: Replies keep a single Re: or Fwd: in every language, list each address once, and quote the text as it is on screen
- **Mail**: Pasted "To:" lines, contacts with a comma in their name and words confirmed with Enter in Japanese or Chinese no longer end up as wrong recipients
- **Mail**: Attachments keep Hindi, Thai and accented names and their extension, and winmail.dat files show all their attachments and text. Attached files that carry a content ID, as Gmail's do, show their paperclip and name in the message list. Files can be attached in a private window of Safari
- **Mail**: Messages with very long headers, lists, style sheets or many bookings open without a wait, and next and previous keep the message on screen until the next one has loaded
- **Mail**: Printing breaks long links, fits wide tables to the paper and includes remote pictures loaded through the server. A conversation with a very long message prints too, with a note where that message is cut short
- **Mail**: A plugin's button at the end of the toolbar is no longer cut in half
- **Filters**: Fixes a data loss: when your filters could not be read from the server, a plugin that updated its own section of the filter script could replace all your filters with it. Now nothing is written then
- **Filters**: Fixes a data loss: rules that stood above Bulwark's own in the filter script were removed at the next change to your filters. They stay now, and such a script can only be edited as text
- **Filters**: Saving a filter keeps the other rules and automatic replies written by hand, by another program, or in another tab or on another device meanwhile. A filter with an empty condition no longer blocks the others, and a change made while the filters are loading is saved once they are there
- **Filters**: With several filter scripts in an account, turning the automatic reply on or off keeps the script that was active. Your rules could stop without a word before
- **Folders**: Settings > Folders deletes a folder together with its mail. It used to say the mail moves to Trash and then failed. In Tabs, the folder menu acts on the folder you clicked also while another account's folder is open
- **Import and export**: A damaged mbox file, attachment, archive or Outlook file no longer ends the import, and the summary names what could not be read. An Outlook import goes on when the file can't be read for a moment
- **Server limits**: Offline mail and changes also sync with servers that allow only small requests, and all events and contacts load from servers that answer in small portions. A message that met a network error is sent again shortly after
- **Calendar**: Repeating events show all their dates, up to the last day and at the right time when the clocks change, such as yearly ones on a weekday, ones with more than 2000 repeats and ones whose first day lies outside the rule
- **Calendar**: Exported and forwarded events keep changed occurrences, the last day of all-day events and of a series, every part of the repeat rule and the mark of a hidden event
- **Calendar**: A new event goes into your own calendar also when it holds only tasks so far, and no longer into a team's
- **Calendar**: A link to one date of a recurring event opens that date, and an event opened by link is saved in its own account (#2476)
- **Calendar**: An invitation shows its organizer, not the person who chairs the meeting, and applying a proposed new time keeps the meeting's place and link
- **Calendar**: Calendars stay listed when their account can't be reached, and an import says how many events were refused and why. What you typed in the editor survives when the window gets narrower or wider
- **Tasks**: Editing a task keeps its exact priority and its reminder, Ctrl+Enter pressed twice creates it once, and hidden task lists stay hidden after switching accounts
- **Contacts**: Editing or importing a contact keeps all job titles, departments, phone types, anniversaries, calendar links and long notes. Opening another contact for editing no longer keeps the first one's fields
- **Contacts**: Taking a sender off the trusted list keeps the contact when its card holds more than the address, and deleting a copy of a contact keeps the members of your groups
- **Contacts**: Members can be removed from any group you can change. Deleting a category names the contacts it could not be removed from, and renaming one no longer merges it with another
- **Files**: Shared files open, rename and download from their owner's account. Files dropped on a shared folder ask before they replace one of the same name, and two uploads with the same name are both kept
- **Files**: Moving many files names the one that was refused and offers Undo for the rest, and a renamed folder keeps its star. Code files, Dockerfiles and Makefiles have a preview
- **Files**: A picture that can't be shown has the file's icon instead of a broken picture
- **Desktop app**: Synced folders and the Files drive keep your changes when a file or folder is changed, renamed or moved on this computer and in Files at the same time. In the drive, a file still gets new versions after its read-only or hidden attribute was changed
- **Desktop app**: On Windows, a shortcut in Files that points to another computer isn't put on yours, and "Recent activity" says so
- **Desktop app**: Menus of the menu bar no longer open under the folder pane
- **Desktop app**: The head of a contact no longer lies on top of its details
- **Accounts**: An account you signed in to again in one tab stays signed in when another tab still has the earlier sign-in and the server refuses it. When the session of one account ends, only the other account's mail is shown
- **Accounts**: Two-step sign-in can be turned off again with your password and a code, also after you signed in with one, and mail keeps loading after you turn it on
- **Settings**: Settings, templates and signatures stay with their account when you switch quickly or have two tabs open. App passwords and API keys work through the end of the day you chose
- **Settings**: Turning on Tabs keeps the page of Settings that is open. It could go back to the one Settings was loaded on
- **Tabs**: A plugin's link to a page of Bulwark opens in a tab instead of rebuilding the whole window. After turning on Tabs, the hint about them only points: the page stays usable, and the next click removes it
- **Tabs**: With a new event, task or contact open, you can go to another tab in Chrome too. Calendar used to jump back in front. The form waits in its tab with everything you typed
- **Tabs**: With the menu bar always shown, and on the Mac, apps in a tab no longer start with an empty band
- **Notifications**: Push notifications name the sender and the subject again and have their buttons. Since 1.24.0, without an app lock they only said "New mail"
- **Notifications**: The cards for notifications and for installing the app wait while a form or a preview is open, instead of covering its buttons
- **Phone**: The card about notifications waits while a sidebar is open
- **Themes**: Hovering a folder, the bell or the account button is visible in every theme, and the sign-in theme set by the admin shows on the first visit as well (#2332, #2326, thanks @l4kr, @DaniilPak and @karmgate)
- **App**: Dates, times, weekdays and calendar names follow your language, date format and time zone in more places. Arrows and panel icons point the right way in right-to-left languages, and dates in a conversation read in the right order
- **App**: In German, tags are called "Labels" everywhere
- **Plugins**: A plugin's popup opens next to its button at once. It used to fly in from the corner of the window
- **Plugins**: Turning a plugin off or removing it takes its badges, buttons and sidebar section away at once, and one that keeps failing on opened messages is turned off. One for sender pictures stays on when its picture server doesn't answer
- **Plugins**: When a plugin that signs, encrypts or checks your mail was turned off because it kept failing, nothing is sent until you choose "Turn on" or "Leave off". One your organisation requires has to run again first
- **Plugins**: With several accounts, each one has its own plugin settings, and after a switch a plugin's page shows the files and documents of the account you switched to. After the update, every account keeps the settings used so far, and one you add later starts with the defaults
- **Admin**: The policy, account and plugin pages say when they could not load and no longer save defaults over what is stored. Adding a domain on the Branding page asks before it drops unsaved changes
- **Admin**: Reverting a setting is refused when it would lock everyone out, and a failed request says why. Number fields can be emptied while typing, and a bcrypt hash in `ADMIN_PASSWORD`, which Bulwark can't use, is reported in the log at the start
- **Updates**: A failed automatic update waits ten minutes before the next try, and a beta is never replaced by an older build unless you ask for it. `bulwark update` installs the version you name, and `bulwark rollback --restore-data=false` keeps the data
- **Installer**: After an uninstall and a reinstall, the next uninstall leaves a firewall alone that you set up yourself in between. What an uninstall could not undo in ufw is named with the commands for it
- **Installer**: `setup.sh` stops with the error when a step fails, and the `docker run` command it prints uses the port you chose and keeps the data. With `--no-caddy`, setup says which Caddy version it needs when the installed one is too old (#2471)

## 1.25.2 (2026-12-25)

1.25.2 is a security release. It is 1.25.1 with one fix and nothing else. If you have accounts on more than one mail server and sign in through SSO or with a one-time code, please update soon.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Sign-in**: Fixes a security problem with accounts on several mail servers in one browser, for sign-ins through SSO or with a one-time code. In Bulwark Lite it also concerns sign-ins with a password alone

## 1.25.1 (2026-12-23)

1.25.1 is a security release. In every version since 1.19.1, anyone could stop a webmail server for all its users, without an account. Two more holes affect servers that let people sign in to a mail server of their own. Please update soon. If you run Bulwark without Docker, update Node.js as well.

It also starts again with a config that is mounted read-only, which 1.25.0 did not.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Sender logos**: The server reads only certificates that look like a mark certificate and limits the work for each lookup, so a sender's logo can't stop the server for everyone (GHSA-8wj9-vc47-pc82)
- **Sender logos**: A sender's name server that doesn't answer no longer holds up sign-ins (GHSA-8wj9-vc47-pc82)
- **Sign-in**: With `ALLOW_CUSTOM_JMAP_ENDPOINT` on, the sign-in requests to a server a user typed go to public addresses only, and its answers have a size and time limit (GHSA-63rh-fm5w-78j5)
- **Node.js**: Installs on their own Node.js need 22.23.4, 24.22.1 or 26.15.1, or a later release of these lines. Older ones can be stopped the same way through Node.js itself, and Node.js 20 has no fixed release. The Docker images have a fixed one

### Changes

- **Sign-in**: Sign-ins and token renewals give up after 30 seconds when the mail server or identity provider doesn't answer
- **Sign-in**: `oauthAllowPrivateEndpoints` covers configured providers only, not servers that users type
- **Server**: Host names in addresses that senders or users chose are looked up in DNS and the hosts file only. Names known only through mDNS or a VPN's own resolver are not found there

### Fixes

- **Server**: The webmail starts with a config folder that is mounted read-only, such as the Kubernetes setup with its config in git
- **Admin**: When a change can't be saved, the running settings stay as they were

## 1.25.0 (2026-12-23)

1.25.0 brings an installer. One command turns a fresh Debian or Ubuntu server into a running Bulwark with HTTPS, and from then on it updates itself: at night, with a backup first, without signing anyone out, and back to the old version by itself when a new one doesn't come up. It takes over an existing Docker Compose install with its data. There are also ready VM images and a one-line command for Proxmox VE.

Folders with different names in each account can be combined into one view, replies can take the message's attachments along, and stars show and set the flag colours of Apple Mail. You choose which app opens at start and the order of the hover buttons. The whole admin console is translated into every language Bulwark has. Every date field follows your date format, and a lock or hide in the organisation policy now holds on every settings row.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Installer and automatic updates

- **Installer**: `curl -fsSL https://bulwarkmail.org/install.sh | sh` sets up Bulwark on Debian 12 or 13 and Ubuntu 22.04 or 24.04, on amd64 and arm64: Docker, the webmail, Caddy with a Let's Encrypt certificate, a firewall and the updater. It asks for the hostname and the JMAP URL, checks the machine first and lists every problem at once. `--no-caddy` keeps your own proxy in front
- **Installer**: Run on a machine with a Docker Compose or `docker run` install, it takes that install over with its volumes and environment
- **Updates**: The updater installs a new release in a nightly window, 48 hours after it came out. Security releases install at the next hourly check. It backs up the data, starts the new version next to the old one, switches over once it is ready and rolls back when it fails. Operating system security updates and the reboots they need are part of it
- **Updates**: Admin > Updates shows what runs, what is available and when it installs, with the log of each run, and has Update now, Roll back, Restart and the settings for channel, window and security releases. On the server, the `bulwark` command does the same
- **Updates**: Images and binaries are installed only after their signed build provenance was checked
- **VM images**: Each release comes with a Debian 13 image with Bulwark set up: qcow2 for KVM and Proxmox VE (amd64 and arm64), OVA for VirtualBox and VMware, VHDX for Hyper-V. The OVA is untested in VMware (#2270)
- **Proxmox VE**: `proxmox.sh` creates a VM from that image with one command in the node's shell

Other installs (your own Docker setup, Kubernetes, Node.js) update the way they did before.

### Changes

- **Mail**: Under All accounts, All unread, All starred and All mail come before the merged folders (#2242, thanks @tioan)
- **Mountain View**: Shared mailboxes are always in the sidebar instead of behind More (#2275, thanks @Davidvanni)
- **Mail**: In the composer header, Discard sits next to Send, with the window button before it (#2278, thanks @einlichtvogel)
- **Mail**: The filter rule editor says when the spam filter flagged mail the rule matches, and that the rule skips it unless "Also move messages marked as spam" is on (#2076)
- **Calendar**: A ticket or event file that doesn't invite you is imported as your own event, so you can edit it and invite others (#2246, thanks @sanitz)
- **App**: After an update, an open tab offers the reload as soon as the server answers with the new version

### Features

- **Mail**: Custom unified folders combine folders with different names from several accounts in one view of the unified mailbox. Make a view with the same name in each account; the messages stay where they are (#2272, thanks @Balestrino)
- **Mail**: "Reply with attachments" and "Reply all with attachments" in a message's menu start the reply with its files attached (#2264, thanks @Davidvanni)
- **Mail**: Stars show the flag colours of Apple Mail and other apps that use the same keywords, and "Star color" in a starred message's menu sets one of seven (#2083, thanks @KhadeerBasha1232 and @tioan)
- **Mail**: The hover buttons of a message row can be put in order in Settings > Message list, plugin and team mailbox buttons included (#2136, thanks @dealerweb and @tioan)
- **Mail**: "Require secure delivery by default" in Settings > Composing turns on "Only deliver over a secure connection" for every message you write (#2265, thanks @madsmh)
- **Mail**: Rules can be made from messages in shared mailboxes and are saved to that mailbox's filters. The Rules menu of a folder is also there for shared mailboxes and for the unified inbox and archive
- **Mail**: The empty reading pane has a Compose button (#2281, thanks @einlichtvogel)
- **Filters**: A rule moves to the top or bottom in one step (#2132, thanks @KhadeerBasha1232 and @IntExCZ)
- **Calendar**: "Birthday address books" in Settings > Calendar picks the address books the birthday calendar uses (#2241, thanks @sanitz)
- **Contacts**: "Copy to new contact" opens a new contact filled in from an existing one (#2066, thanks @KhadeerBasha1232 and @andifromtheblock)
- **Files**: "Show hidden files" in the toolbar shows or hides files whose name starts with a dot (#2150, thanks @rohitrhmn1)
- **Settings**: "Open at start" picks the app Bulwark opens with: Mail, Calendar, Contacts or Tasks (#2164, thanks @KhadeerBasha1232 and @sferay)
- **Accounts**: Your avatar shows the photo from your identity provider when you sign in through SSO (#2118, thanks @KhadeerBasha1232 and @Kalitsune)
- **App**: A thin bar at the top shows that a page is loading when it takes longer than 300 ms (#2196, thanks @KhadeerBasha1232 and @HenockMkb)
- **Sync**: The date format and Do not disturb are included in the settings shared with the mobile app

### For administrators

- **Admin**: The admin console is translated into every language of the webmail (#2078, #2235, thanks @dealerweb and @Mohammod-Tasin)
- **Sign-in**: `loginServerId` in a `DOMAIN_BRANDING` entry, or "Sign-in server" on the Branding page, binds a web address to one mail server. With `AUTO_SSO_ENABLED` the address goes straight to that server's identity provider (#2273, thanks @PawsFunctions)
- **Policy**: A setting locked or hidden in `policy.json` is locked or hidden on every settings row, also in the menus outside Settings (#2231, #2230, thanks @dealerweb)
- **Policy**: `startApp` and `requireTlsDefault` can be set and locked, and `hoverActions` takes plugin and team buttons
- **Mail**: Stalwart's spam score and AI verdict can be shown in the message details again, with "Show Stalwart's spam score" in the admin settings or `STALWART_SPAM_HEADERS=true`. It is off by default because someone with an account on the same server can forge these headers (#2260, thanks @SignalTraceLab)
- **Start-up**: When `config.json`, `policy.json` or `admin.json` exists but can't be read, Bulwark answers 503 and names the file in the log instead of starting the setup wizard (#2268)
- **Shared volume**: Two containers on one data volume no longer overwrite each other's changes, and see each other's admin password changes and sign-outs (#2256)
- **Desktop app**: The policy templates include how long the permission to decrypt mail may last (bulwarkmail/desktop#20, thanks @l21n)

### For plugin authors

- **Permissions**: `media:microphone`, `media:camera` and `media:screen` let a privileged plugin use the microphone, the camera and screen sharing in its own frames, and `ui:fullscreen` lets any plugin fill the screen. The user is asked for the media permissions even when an admin installed the plugin, and can take each one back (#2274, thanks @ngres)
- **Send checks**: `onBeforeEmailSend` can return `{ subject }` to send the message with another subject when it says `canReplaceSubject: true`. The other checks then run again (#2107, thanks @MAmmaadTehseen and @permanetjv)
- **Compose**: Blank lines in the text of `compose.reply` start a new paragraph (#2228, thanks @rev2ret and @HIY-BLN)

### Fixes

- **Mail**: Reply answers the message it was pressed on, with that message's Reply-To and full text, also when the message was still loading or another one was opened meanwhile (#2271, thanks @proxforge)
- **Mail**: The quoted original stays readable in the composer in a dark theme (#2232, thanks @AlphaJack)
- **Mail**: Tab on a suggested recipient keeps the focus in the field, so the next one can be typed (#2282, thanks @mmomjian)
- **Mail**: Headings 3 to 6 and the style of lists survive when a draft from another app is opened (#2249, thanks @jowitte)
- **Mail**: The list keeps its scroll position when a message is opened and closed in the Focused list layout (#2259, thanks @Davidvanni)
- **Mail**: "Select all conversations" names and counts the open folder also in another login's account (#2280, thanks @mentax007)
- **Mail**: Unsubscribing by mail is sent from the alias the newsletter came to (bulwarkmail/desktop#28, thanks @vDorst)
- **Mail**: Previews in the message list no longer show HTML comments and tags (#2236)
- **Mail**: The "continue draft" bar goes away once its draft is deleted (#2279, thanks @einlichtvogel)
- **Mail**: A new message no longer starts with the tags of the message open beside it
- **Mail**: Search on this device finds Russian words whether they are written with е or ё (#2247, thanks @vadss)
- **Mail**: A shared mailbox shows its icon also when the server names its account without an address
- **Filters**: A rule that only stops further rules stays that way when it is edited (#2245, thanks @remipcomaite)
- **Filters**: On a server moved from Stalwart 0.16 to 1.x, saving the filters brings back an auto-reply that had stopped because the server renamed its vacation script (#2291, thanks @shukiv)
- **Pro**: A reload keeps the message in the Mail tab instead of opening a new tab (#2239, thanks @rev2ret and @fpauser)
- **Calendar**: A single event given in UTC is imported in your time zone (#2248, thanks @sanitz)
- **Calendar**: Meeting polls and booking pages can be made when you signed in through SSO or without "Remember me"
- **Settings**: Every date field uses the date format from Settings instead of the browser's, and a date that can't be read stops the save instead of being dropped (#2167, thanks @l4kr)
- **Admin**: The data loss prevention section is in the admin navigation and its search (thanks @dealerweb)
- **Languages**: Norwegian Bokmål and Nynorsk are corrected, and texts left in English are translated (#2253, thanks @gaupe75)

## 1.24.0 (2026-12-19)

1.24.0 makes plugins part of the app. Their notices, sidebar rows, detail rows, badges and event buttons are drawn by Bulwark itself, show with the page instead of after it, and follow the theme, text size and right-to-left layouts. Plugin buttons that don't fit a toolbar go into its own More menu. On a phone every plugin can be reached: panels open over the whole screen, dialogs fill it or come up as sheets, and plugin actions sit in the menus. Each plugin has its own page in Settings > Add-ons, with a settings form drawn like the app's. All official plugins have new versions for 1.24.

The mail sidebar has a new look, and small questions such as a link, a folder to move to or a send time open as popovers at the button that asked instead of dialogs in the middle of the screen. Remote pictures can load through a remote content proxy you already run. The calendar gets Team week and Team month views that show who is away on each day. A reload draws the rail, the folder column, the list and the message where they were, and a linked message opens in its own folder without passing through the Inbox.

1.24.0 fixes a security issue in filter rules made from a received message (GHSA-r8v3-4qf2-r9vw), which affects 1.22.0 to 1.23.0. Translation no longer goes to the public MyMemory service: servers that translated without `LIBRETRANSLATE_URL` have no translation after the update until the administrator sets up LibreTranslate.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Breaking Changes

- **Translation**: The webmail no longer sends message text to the public MyMemory service. Plugins translate only through your own LibreTranslate (`LIBRETRANSLATE_URL`); without it, translation is off and the Translate plugin tells users to ask their administrator. Installs that relied on the old default need to set up LibreTranslate to keep translating. `TRANSLATION_PROVIDER=mymemory` now turns translation off
- **Plugins**: The new versions of the official plugins need Bulwark 1.24. Update Bulwark first, then the plugins

### Security

- **Filters**: A crafted mail subject could become live Sieve code after **Create rule**, discarding or redirecting all incoming mail. A filter rule made from a received message could change other parts of the user's server-side filter script the next time the filters were saved. Values are now written on one line, and the script's marked sections are only read where they stand as comments of the script itself. Affects 1.22.0 to 1.23.0 (GHSA-r8v3-4qf2-r9vw)
- **Mail**: Spam and AI verdict headers count only when they stand above the receiving server's own Received line. A sender could put a green AI verdict on their own mail with an `X-Spam-LLM` or `X-Spam-AI` header (#2144, thanks @rev2ret)
- **Docker**: The images are built on Node.js 26.15.1, which fixes a memory corruption in `JSON.parse` (CVE-2026-143945)
- **Plugins**: A pattern in a plugin's settings runs in linear time, so no value can stall the server or the browser. Patterns with backreferences or lookaround are refused at install
- **Plugins**: A plugin can copy to the clipboard or open a calendar event only right after the user acted on that plugin
- **Plugins**: Plugin notices above a message carry the plugin's name, and those that state a verdict carry a plugin mark, so they can't pass for the reader's own security notices
- **Plugins**: Sign-out forgets the sender pictures, notices and detail rows plugins gave for that account, and a device wipe leaves no plugin data behind
- **Plugins**: A user's `secret` plugin settings stay in the browser they were typed in and are no longer synced
- **Plugins**: Links in a plugin's detail rows and settings help go through the link checks also on a middle click and from the browser's menu
- **Plugins**: Withdrawing an approval request takes only the caller's part of a request several users made
- **Plugins**: One failed read of the plugin registry no longer removes the admin's plugins from every browser
- **Dependencies**: vite and semver are updated for their security advisories

### Changes

- **Mail**: The mail sidebar has a new look: folders are rounded rows with the open one tinted, unread counts are small badges, and section headings are quieter with their buttons showing on hover
- **Mail**: Inserting a link or a picture, Move to, renaming an attachment, Send later, a quick rule, the template picker, Copy to calendar, the question which events of a series to change and the address book picker open as popovers at the button that asked, instead of dialogs in the middle of the screen
- **Mail**: Unified Inbox and the other unified views hold the accounts of every signed-in login by default, not only the active one's (#2179)
- **Mail**: The hover buttons of a message row no longer cover its date and the other details on the row (#2181, thanks @mmomjian)
- **Team mailboxes**: Assign opens as a popover at its button and assigns on the click, and the team filters show in the unified mailbox too
- **Plugins**: Plugin buttons that don't fit the top bar, the reader toolbar, the selection bar or the composer go into that bar's own menu, as a section named after the plugin at its end. The separate puzzle button for plugin actions is gone
- **Plugins**: Plugin buttons, sidebar sections and list badges show with the page on the next load, before the plugins have started, and a plugin's frames keep their place while they load, so the page no longer jumps when plugins come up
- **Plugins**: Each plugin has its own page in Settings > Add-ons: its settings drawn like the rest of Settings, its connected accounts with Disconnect, and Details with its version, permissions, Reset settings and Remove. Lists of domains or addresses are entered as tags, and a value that doesn't fit says what to change
- **Plugins**: On a phone, plugin panels open over the whole screen with a back arrow and the plugin's name, plugin dialogs fill the screen with their buttons at the bottom, and short questions are sheets from the bottom. Panels next to a message open from its More panel, composer panels from Options, and the side panel and rail entries from the phone header's ⋮
- **Plugins**: On a touch screen, selecting text in a message shows a Selection actions button for the plugins' entries
- **Plugins**: Plugin pages that don't fit the phone's tab bar go into a More entry there
- **Plugins**: A plugin's part that can't be shown leaves one grey line, "<Plugin> could not be shown", with Retry, instead of an empty space
- **Plugins**: A plugin update keeps the plugin on and asks only for the permissions it adds
- **Plugins**: Turning a plugin off keeps what users stored in it and the accounts they connected; turning it on again brings it back as they left it
- **Plugins**: Disconnect in Settings > Add-ons lets the plugin revoke its access on the service first
- **Plugins**: List filters of plugins look like the team mailbox filters, and scroll sideways on a phone
- **Plugins**: Sender pictures from plugins such as Gravatar show in every avatar, and from the first render of the next page load
- **Category tabs**: The tab row has scroll buttons when the tabs don't fit, and keeps the picked tab in view
- **Settings**: Settings > Filters lists filter rules left by a plugin that isn't installed, as "Rules from" and its id, and lets you remove them

### Features

- **Mail**: With `REMOTE_CONTENT_PROXY_URL` and `REMOTE_CONTENT_PROXY_KEY` (or `REMOTE_CONTENT_PROXY_KEY_FILE`) set, "Remote pictures through this server" asks your own remote content proxy for each picture instead of fetching it itself, so pictures share that proxy's cache and way out with the other mail clients behind it. The session check, the size cap and the picture check apply as before (#1021, thanks @loxK)
- **Mail**: A shared account can have its own icon or picture: right-click it in the sidebar and choose "Change icon or image…". It is saved as a contact in a shared address book, so everyone who has that book sees it; without a writable shared book it goes to your own and only you see it
- **Mail**: A mail with a Bulwark licence file attached offers "Activate licence" above the message to an admin, and "Replace licence" where one is installed. Everyone else is pointed to the admin sign-in
- **Mail**: A single message of a conversation can be exported as .eml from its menu and dragged out as a file (#2199, thanks @magnetic6)
- **Mail**: "Attachment buttons" in Settings > Reading > Attachments chooses which of Download, Save to Files, Rename and Copy as file an attachment above the message shows. A click on the tile still opens the file (#2170, thanks @jannis6023)
- **Mail**: A download that takes longer than a second shows a toast with the file name, the percentage and Cancel (#2160, thanks @vj1235432)
- **Mail**: `d` deletes the open or selected message, and Space pages through the reading pane (#2154, thanks @joebitcoinorg and @rev2ret)
- **Calendar**: Team week and Team month show the people or contact group you add as rows and mark for each day who is away, partly busy or tentative, with a count of the people away (#1878, thanks @w9n and @RobinSchuerer)
- **Calendar**: Private and hidden events carry a mark in the agenda and on event cards (#2195, thanks @KhadeerBasha1232)
- **Calendar**: "New task" from a right-click on a day fills in that day as the due date (#2190, thanks @sanitz)
- **Calendar**: The event editor says "This event is in the past: attendees will not be notified." where that is the case (#2073, thanks @chutescarabee7)
- **Calendar, Contacts**: A shared address book or calendar you can write to can be the default for new contacts and events (#2109, thanks @HIY-BLN)
- **Plugins**: Kit 4 gives plugins menus, date and time fields, tag fields, colour swatches, a chat box, Markdown, skeletons and error states, all with 44 px touch targets, following the list density and text size

### For plugin authors

- **Host-drawn surfaces**: `onReaderNotices` and `api.ui.setReaderNotices` (notices above a message), `api.ui.setSidebarSection` (a sidebar section as rows, with calendar colour dots, group headings and header buttons), `onEmailDetailRows` (rows in the message details), `api.ui.setKeywordBadges` (list badges per keyword), and `setActions` on `calendar-event-actions` and `calendar-event-detail` (event buttons, with `hasMeetingLink` and `notMeetingLink`). No new permission
- **API**: `api.translate` (`text`, `languages`, `detect`) behind the new `translate` permission, with typed errors such as `not_configured`; message views carry `language` and `detectedLanguage`
- **API**: `api.storage.onChange`, `api.config.onChange`, `api.ui.setOfferedSlots`, `api.ui.setActionState`, `api.email.getHeaders`, `api.ui.openEvent`, `api.ui.copyText`, and `items`, `detail`, `checkbox` and `link` on `confirm` and `alert`, `validate` on `prompt`
- **Hooks**: `onUninstall`, `onDisconnect` and `onMailAccountsChange`; `composerId` in `onComposeSend` and `onBeforeDraftAutoSave`; shortcuts and command palette entries get the view, the composer and the open message
- **Hooks**: `onBeforeEmailDelete` is called once per Delete with all its messages, and the user sees a line when a plugin stops the action (#2177)
- **Actions**: `primary` marks the main action, which folds last; `static` lets the host draw an action before the plugin starts; `disabled` on composer actions
- **Frames**: `placeholderHeight` reserves a frame's height the first time; the panel slots and `app-page` get `deviceType` and `hostShowsTitle`; every `shouldShow` gets `deviceType`
- **Phones**: `openPanel` opens a full-screen view on a phone instead of answering `null`. There it, `togglePanel` and `openDialog` without `anchor` need a user action on the plugin in the last 5 seconds, and reject with `user_action_required` otherwise
- **Settings**: `settingsSchema` takes `secret` and `list` fields and `{ value, label }` options; every field takes `placeholder`, `unit`, `step`, `group`, `visibleWhen`, `help`, `pattern`, `error` and `required`
- **Folders**: A managed plugin can give its custom mail folder labels in the user's language (#2207, thanks @zbyte)
- **Deprecated**: the frame slots `toolbar-actions`, `context-menu-email`, `composer-toolbar`, `attachment-actions` and `composer-attachment-source`, the kit's `Card`, the pill look of `Badge` and `InfoBar`'s `eyebrow`, and `/api/translate` through `apiPostPaths`. All still work. The plugin guide on the website lists what replaces each

### For administrators

- **Scheduling**: Meeting polls and booking pages have switches under Admin > Settings > Scheduling, which win over `MEETING_POLLS_ENABLED` and `BOOKING_PAGES_ENABLED`. While they are off, the calendar shows admins "Turn on meeting polls" and "Turn on booking pages"
- **Compose**: The +tag on the From address in the composer can be turned off in the admin dashboard or with `SUB_ADDRESSING_ENABLED=false` (#2058, thanks @mttfire21)
- **Translation**: `TRANSLATION_PROVIDER` takes `libretranslate` (the default) or `off`. Each user can translate 30 times a minute and 300 times an hour
- **Plugins**: The plugin's page in the admin console draws its settings in groups, with fields that show only when needed and a check on each value; Save names a required field left empty, and saved secrets are masked (#2052)
- **Plugins**: Removing a plugin deletes the accounts all users connected for it, on the server at once. Turning it off keeps them
- **Plugins**: A user who removes their own plugin before an admin decided on it withdraws the approval request
- **Plugins**: A device wipe removes every plugin from that browser. Plugins you installed come back at the next sign-in

### Performance

- **Start-up**: The first requests to the mail server are sent together and none twice, and calendars, contacts, files and other parts that the mail view doesn't need load when they are first used
- **Start-up**: Fonts that were never used are no longer preloaded, and styles the first screen doesn't need load after it
- **Mail**: Going back to a folder that hasn't changed asks the server nothing, an opened message's body is kept for the next time, and sending or switching to an account already loaded makes fewer requests
- **Calendar**: The calendars and events of shared accounts load a few at a time instead of one after the other (#2203, thanks @vj1235432)
- **Server**: Chromium reuses the CORS preflight for JMAP calls (#2166, thanks @vj1235432)

### Fixes

- **Loading**: A reload draws the navigation rail with its logo, admin entry and storage ring, the folder column with your own folders, and the list and message at their last sizes, so nothing moves when the data arrives
- **Loading**: A reloaded message link opens in the message's own folder and account, without showing your own Inbox first, and the reading pane holds the message's place instead of staying blank
- **Loading**: Team mailbox filters, Assign and Done, the note field, the reply box, sender pictures, attachment rows in the list and shared account pictures keep their place while a message loads
- **Mail**: Out of office shows as on only within its period and as the server runs it, turning it off from the sidebar ends its forwarding too, and its recipients survive a save that is still under way (#2219, thanks @dealerweb)
- **Mail**: Report spam in the reader toolbar of an open conversation moves the whole conversation (#2178)
- **Mail**: Deleting from a search across all folders no longer depends on the folder browsed before the search (#2175)
- **Mail**: The delete question and its toast count what is deleted, and a delete across two accounts whose second part fails keeps Undo for the first (#2174, #2173)
- **Mail**: The Empty Trash question counts the messages of the account on screen (#2214, thanks @mentax007)
- **Mail**: Confirm questions no longer show blank in the first second after the mail view opens (#2176)
- **Mail**: Sending a reply from a draft or a delayed message marks the original as answered (#985)
- **Mail**: A reply to a message you sent yourself from a shared mailbox takes its sender and recipients from that mailbox (#2194, thanks @RichardHeilmann)
- **Mail**: A folder rule made from a message also catches mail the spam filter flagged but the server still delivers to the Inbox (#2076)
- **Mail**: Where a newsletter offers unsubscribing by mail and by a one-click link, Unsubscribe uses the mail with its confirmation, since opening the one-click link in a tab often fails (#2211, thanks @tobymarks)
- **Mail**: Large messages and attachments are fetched when you drag them, not on hover (#2165, thanks @vj1235432)
- **Mail**: A folder list whose last state belongs to another account is loaded anew instead of caught up (#2172, thanks @Mohammod-Tasin)
- **Mail**: The mail frame is sized to content that is positioned outside the text flow (#2197, thanks @eslevitt)
- **Mail**: Dark mode leaves transparent photos and illustrations in mail as they are, and the text keeps its colour when you come back from the calendar (#2213, thanks @luca-wsb)
- **Mail**: The reading place is kept also where the phone reader scrolls with the page
- **Mountain View**: The top bar no longer shows your own address in the unified mailbox and in shared mailboxes (#2182, thanks @andreigae)
- **Pro**: Closing the active tab goes to the tab used last (#2159, thanks @rev2ret)
- **Calendar**: A meeting made in someone else's shared calendar is organised by that calendar's owner, so invitations go out (#2158, thanks @chutescarabee7 and @rev2ret)
- **Calendar**: Changes in the calendars of shared accounts reach the open calendar (#2209, thanks @chutescarabee7 and @lumpenop)
- **Calendar**: Subscribed ICS calendars read event times with a `Z` as UTC (bulwarkmail/desktop#14, thanks @myriad007)
- **Tasks**: Tasks without progress show under Pending (#2193, thanks @piepmax)
- **Tasks**: The open task panel follows a change made to the task in the list (#2189, thanks @sanitz)
- **Desktop app**: On macOS the window buttons have their own strip and no longer lie over the app rail and the folder column (bulwarkmail/desktop#19, thanks @systemflair)
- **Admin**: The navigation rail is whole again in the admin dashboard, and going back to mail no longer shows a black screen
- **Admin**: Saving admin changes on Windows retries while another process holds the file, and the policy simulator no longer stretches the page (thanks @dealerweb)
- **Settings**: The page lists of Settings and the admin dashboard show their scrollbar only on hover (#2200, thanks @KhadeerBasha1232)
- **Plugins**: A plugin's translated name shows in its dialogs, frames and notices (#2157, thanks @Mohammod-Tasin)
- **Plugins**: A plugin that sends raw mail from another account's message reaches the right account (bulwarkmail/plugins#67, thanks @OMFA0)
- **Start-up**: The directory and filter loads at start-up no longer count as user requests (#2180)

## 1.23.0 (2026-12-15)

[![Support plans for Bulwark are on the way.](https://img.rath.li/bulwarkmail/webmail/release-1.23.0/support-plans-97bed00d.png)](https://bulwarkmail.org/support#sign-up)

Support subscriptions for Bulwark are planned: early security notices, an LTS release line and answers to your support requests. Nothing is on sale yet. [Sign up](https://bulwarkmail.org/support#sign-up), tell us how many users you have and what you need, and we write to you when it starts. Bulwark stays free software, and nothing changes without a licence.

1.23.0 needs Stalwart 1.0.3 or newer. Stalwart 0.16 is no longer supported: instances on 0.16 stay on 1.22.2 until the mail server is upgraded. Updating Bulwark is supported from 1.10.0 on. Plugin bundles, extension directory signatures, app lock and support licences now use post-quantum hybrid signatures and keys.

1.23.0 also reworks the everyday screens. The composer puts Send on top and its tools under the subject, with formatting behind one button and a small bar over selected text. The account menu offers "All accounts", Compose heads the app rail, a reply takes the reading pane, and the command palette leads with what you do most. Filter rules read as sentences, contacts and files are selected with one checkbox per row, the event editor opens on a short form, and phones get a calendar with a week strip over one list. The calendar adds booking pages, meeting polls, rooms and event categories. Admins can sign in to the dashboard with SSO or through a group at the identity provider and turn the shared admin password off, see and end admin sessions, search and export the audit log, and preview policy changes before saving them. The setup wizard has three steps, and the new Licence page takes a support licence. Onyx is a new theme, Undo toasts gather into one deck, and Bulwark is now available in Slovenian.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Breaking Changes

- **Stalwart**: Bulwark needs Stalwart 1.0.3 or newer, and Stalwart 0.16 is no longer supported. Stay on Bulwark 1.22.2 until the mail server runs 1.0.3 or later. On an older server every sign-in path says "Bulwark needs Stalwart 1.0.3 or later. Update Stalwart, or use Bulwark 1.22 until then.": the password and two-step sign-in, OAuth and SSO, Lite, the desktop sign-in, pairing a phone and restoring accounts from a backup
- **Admin**: "Auto-configure OAuth" in Admin > Authentication says so when it meets a Stalwart older than 1.0.3, instead of failing
- **Updating**: Updating is supported from 1.10.0 on. Settings a browser kept from before 1.10.0 start over from the defaults instead of being converted, and sign-ins, pairing proofs and document editor tokens from before 1.10.0 are no longer read, so those users sign in again. Files and tags that older versions stored on the mail server are still converted

### Post-quantum signatures

- **Extension directory**: Bulwark checks the extension directory's hybrid signatures (ML-DSA-65 with Ed25519) and refuses an answer that drops back to Ed25519 alone. For a self-hosted directory that signs with Ed25519 only, the Marketplace page warns and offers "Require post-quantum signatures", which refuses that directory's extensions. It is off by default and turns on by itself on 1 January 2030; `EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM` sets it too. Add the directory's post-quantum root key to `EXTENSION_DIRECTORY_ROOT_KEYS` as `mldsa65-ed25519:<key>`. The Marketplace page also shows a directory that doesn't sign at all and a signing setting it can't read
- **Plugins**: The server signs each plugin bundle with ML-DSA-65 and Ed25519 when it is installed or updated, and the signature covers the plugin's id, version, tier and permissions. Browsers take what a plugin may do only from that signature, and a server with a signing key no longer loads an unsigned bundle. Plugins installed before are signed once at the first start of this version
- **Plugins**: The Plugins page in the admin shows when plugins are signed with Ed25519 alone, for example on a read-only config without a post-quantum key, and lists refused plugins with what they were signed as and "Sign as installed". Users see in Settings why a plugin doesn't run. With several instances, write one key file with `scripts/plugin-signing-pq-key.mjs` and point `PLUGIN_SIGNING_PQ_KEY_FILE` at it on every instance
- **App lock**: What app lock keeps while the app is locked is sealed with a post-quantum hybrid key (ML-KEM-768 with X25519), also when the app locks offline. When part of the app can't load, items are locked with the older encryption and the app says so once they open again
- **Pop-out windows**: A sign-in handed to a pop-out or another window is sealed with the same hybrid key, and with P-256 only when the post-quantum code can't load
- **Licence**: The Licence page reads post-quantum licence files (BWL2) next to the older ones, and keeps an installed post-quantum licence when a sync offers one signed with Ed25519 only

### Security

- **Plugins**: With several logins in one browser, a plugin's requests through the plugin proxy and its saved credentials belong to the login on screen. They went to the first signed-in login, so a credential connected from the second login was stored for the first, and a plugin could name the login itself (GHSA-r95c-92m9-gxcj, thanks @cameronchittick)
- **Sign-in**: A server kept for extra accounts is refused on every route that signs the browser in while no other server is signed in: the password and TOTP login, single sign-on, the sign-in of the installed web app and the desktop app, and the session context. An extra account that is already signed in keeps renewing (GHSA-qxv2-q3jg-79ww, thanks @DenDizirik)
- **Mobile app**: The phone app no longer gets a server kept for extra accounts, in the sign-in hand-off or by pairing, since the webmail can't see what else the phone is signed in to. A phone that renews its sign-in to such a server through the webmail is signed out of that account at the next renewal (GHSA-qxv2-q3jg-79ww)
- **Mail**: A link to a part of a message in conversation view goes through the attachment check, as it does in the reader (GHSA-xvjh-v9c6-qcvc)
- **Login page**: Bulwark no longer tells visitors who aren't signed in which version it runs. The login page has no version line or update notice, the update status answers a signed-out visitor with nothing, the connector probe (`/api/connector/capabilities`, Lite's `connector.json`) leaves the version out, and the admin sidebar shows it only after sign-in. `LOGIN_SHOW_VERSION` and the "Show version" setting in Admin > Server are gone; a value still set is ignored

### Changes

- **Compose**: Compose heads the navigation rail on every page, except under Mountain View, which keeps its own. On a phone and in Pro panes it floats over the message list, so the phone's tab bar has room for every app. The "Compose button" setting in Settings > Appearance is gone
- **Compose**: The composer has Discard and Send in its top row and Attach, Templates, Options and Tags in a row under the subject, named where the words fit. The formatting toolbar folds away behind "Formatting"; with a mouse, a small bar over selected text offers bold, italic, underline, the lists and a link. Opened once, the toolbar stays open on that device, and Alt+F10 opens it from the text. On a phone the toolbar keeps to one row and the To row is one line high while its addresses fit
- **Mail**: With "Replies under the message" on, a reply or forward takes the reading pane under the toolbar and subject, and the message folds to one line with who wrote it, its first words and when. That line opens the message again and folds the reply to a bar at the foot of the pane. Before, the two shared the pane behind a divider
- **Mail**: On a phone the messages of a conversation show as rows instead of cards, the reply buttons stay on one row, and search is one row instead of a title over a second search bar
- **Mail**: Delete destroys only the messages that are themselves in Trash or Junk and moves the rest to Trash with Undo. A message that is also kept in another folder is taken out of Trash instead of destroyed. The question before deleting a conversation row asks about that conversation and says how many messages "Delete forever" takes
- **Mail**: Archive, spam, pin, tag, move, delete and the cursor keys act on every message a conversation row holds, in folders and in search results. Drafts stay out of these actions, Sent copies stay in Sent on Archive, and the app says why when nothing is left to act on
- **Mail**: Notices in the reader, such as blocked pictures or a sent read receipt, and a plugin's info bar show as one row with a plain icon
- **Mail**: A shared folder has a readable address, such as /mail/folder/inbox?owner=<account>
- **Mail**: The open message stays on screen while the next one loads, instead of a placeholder
- **Command palette**: Ctrl+K lists the actions first (in Mail, Compose and Search lead), then the apps, then the folders. Each folder shows the folder or account it sits in and can be found by either
- **Settings**: "Addresses and signatures" in Settings > Account lists the addresses you send from, and each is edited in one place: its name, signature, "Use for new mail", reply-to address, "Always Bcc", whether it is the default, and delete. The "Edit addressesâ€¦" dialog and the signature editors in Settings > Composing are gone
- **Settings**: Encryption at rest turns on as Enabled, without the AES-128 and AES-256 choice that Stalwart 1.0.3 no longer has
- **Filters**: Each rule reads as one sentence with its own switch, such as "From lufthansa.com or bahn.de â†’ Move to folder Travel". A new rule starts from what should happen ("Move mail into a folder", "Tag mail about a topic", "Forward mail to another address" and more) and then asks which mail, with rarely used settings under "More options". Rules made in another app are marked as such, and filters kept as a script show read-only with "Show script". The "Expanded view" setting and the rule templates are gone
- **Calendar**: The event editor opens on a short form with example text in its fields. Show as, status, visibility, colour and files sit under "More options", which opens by itself for an event that uses one of them. "Find a time" under the people opens everyone's free time there, in place of Suggest times and "Availabilityâ€¦"
- **Calendar**: On a phone the calendar opens on a week strip over one continuous list of days, with a line for now. The views are in the menu under the title, the header is one row, a swipe pages through the weeks, and each phone keeps the view last picked on it
- **Contacts**: Contacts are selected with one checkbox per row, or a long press on a phone. The detail pane then shows who is selected, with Send email and every other action for all of them. A new contact opens on name, email and phone, with the other fields one click away and "Save to" beside Save
- **Files**: Upload sits in the Files header with New beside it, and the details pane shows what is selected and what can be done with it in words, instead of a row of icons in the header. Empty trash shows only while the trash holds something
- **Folders**: For new users the folder list shows only unread counts; "Show total message count" in Settings > Appearance adds the totals
- **Sign-in**: Saved accounts on the sign-in page show as rows, and its warnings are plain text instead of yellow
- **Interface**: Lists, settings, the admin console and the setup wizard use plain rows and lines where they had boxes, cards and pills, and say things once: an empty folder, no search results, the message details. Each app, folder and action has one icon wherever it shows; contacts are two people and a contact group three
- **Admin**: The overview page is gone. The admin sidebar shows each page's state, such as "Up to date", plugins waiting for approval or the days left on a licence, and /admin and old links to the overview open the page that needs attention, which says why under its title. The storage line moved to Monitoring
- **Admin**: "Auto-configure OAuth" gives the webmail's sign-ins mail, contacts, calendars, files, security and settings. "Allow full access" adds everything the account can do, which Stalwart superusers need to open the admin dashboard through SSO. Signing out keeps the consent given at the identity provider (#1611, thanks @tvaril)
- **Setup**: The setup wizard has three steps: Mail server, Sign-in and Admin password. The session secret, settings sync, usage stats, logging, branding and the config lock sit under "More settings" on the last step, with their defaults spelled out. The connection test says why it failed and what to fix, the single sign-on step lists the redirect URIs to register with a Copy button, a token that doesn't match says to copy it again, and finishing signs the admin in
- **Docker**: The image has a `/app/data/license` folder, and the repository's `docker-compose.yml` mounts it as the volume `bulwark-license`. If your compose file mounts the data folders one by one and you install a licence, add a volume for this one too, or the licence is gone when the container is recreated

### Features

- **Mail**: With the unified mailbox spanning accounts and more than one account signed in, "All accounts" heads the account menu. It lists the folders of every account as one in the sidebar, in place of the account's own, and picking an account goes back to its folders
- **Mail**: Alt+1 to Alt+9 switch to the accounts in the account list (#2021, thanks @jowitte)
- **Mail**: Undo toasts gather into one deck. Hover it, tap it on a phone, or reach it with Alt+Shift+N and Shift+Tab, and it fans out so any of the last 10 actions can be undone on its own; Ctrl+Z still undoes the newest first (#1865, thanks @l4kr)
- **Mail**: "Always collapse quoted text" in Settings > Reading hides quoted text behind â€¢â€¢â€¢ also when a reply or signature follows it
- **Mail**: "Show the whole conversation" in Settings > Reading, turned off, opens only the message you click, without the rest of its conversation
- **Mail**: A message you answered says so above it: "You replied to this message on <date>" or "You forwarded this message on <date>" (#2081, thanks @chutescarabee7)
- **Mail**: "Move conversation toâ€¦" in the reader's More menu moves the whole conversation
- **Mail**: "Rename favouriteâ€¦" gives a favourite its own name while the folder keeps its own, and the Scheduled view can be a favourite (#2027, thanks @douglumpkin)
- **Mail**: Message headers show the name saved in your contacts for an address that comes without one (#2016, thanks @ibayue)
- **Mail**: On a phone the sender header has the name with a short date, the address under it, To and CC with two recipients and a count of the rest, and the unsubscribe offer as a quiet line. The details open from the chevron (#2017, thanks @ibayue)
- **Mountain View**: "Print all" beside the subject prints the whole conversation, folded messages included (#2029, thanks @pcatapan)
- **Mountain View**: The top bar names the active account when more than one is signed in
- **Compose**: "Signature" in the composer's tools puts your signature into a message that has none, for example with automatic signatures off or after you deleted it
- **Compose**: A recipient at a misspelt provider domain, such as gmial.com, gets "Did you mean â€¦?" with the right address
- **Compose**: An attachment dragged from another Bulwark window is attached to the message (#2089, thanks @creyD)
- **Compose**: A template in a shared mailbox can send from each member's own address, from the mailbox, or from a fixed address (#2069, thanks @creyD)
- **Compose**: "Collect addresses you write to" in Settings keeps people you send mail to, who are in none of your address books, in a "Collected Addresses" book on the server and suggests them. It is off until turned on (#2084, thanks @Davidvanni)
- **Compose**: The composer flags external recipients and a missing classification label, checks the message against the organisation's data protection rules before sending, and asks for encryption when the picked label requires it
- **Navigation rail**: Entries that don't fit the rail's height go into a More entry at its end, with their counts. More shows a dot while one of them has something new (#1932, thanks @HOLOEYE-JZ)
- **Calendar**: Events show and edit their categories (#1820, thanks @Cafun)
- **Calendar**: "Map service for addresses" in the calendar settings picks the service an event's address opens in (#1972, thanks @motofix)
- **Calendar**: Dragging across days in the week view's all-day row creates a multi-day event (#2038, thanks @chutescarabee7)
- **Calendar**: A free strip beside events keeps an occupied slot clickable for a new event (#2011, thanks @chutescarabee7)
- **Calendar**: "Rooms and resources" in the event editor finds rooms and equipment and invites them
- **Calendar**: "Booking pages" publish times others can book, with the requests to review in the calendar, and "Meeting polls" let guests vote on times and open the chosen one as an event. Guest pages are in the guest's language and are not part of Lite
- **Tasks**: Editing or deleting a repeating task asks whether it applies to "This task only", "This and following tasks" or "All tasks", as events do (#1978, thanks @sanitz)
- **Tasks**: The task editor lists a task's links, and a task a plugin made from a message opens that message
- **Contacts**: Recent emails on a contact's card include mail in the shared mailboxes your unified mailbox includes, marked with their account (#1996, thanks @andreigae)
- **Contacts**: Departments can be browsed and shared work profiles searched in Contacts
- **Themes**: Onyx is a new built-in theme in neutral black and graphite, with unread mail raised above read mail
- **Themes**: Folder rows say how deep they sit, so a theme can style them by level (#2050, thanks @cameronchittick)
- **Admin**: "Sign in with SSO" on the admin sign-in page signs in through the identity provider with a mail account that may open the dashboard. "Admin password sign-in" in Admin > Authentication, or `ADMIN_PASSWORD_LOGIN=false`, turns the shared admin password off and ends the sessions it opened. It can be turned off only from a session a mail account opened, and `ADMIN_PASSWORD_LOGIN=true` in the environment always brings it back
- **Admin**: Members of the groups listed under "Admin groups" in Admin > Authentication, or in `ADMIN_GROUPS`, open the dashboard as Stalwart admins do. The groups come from the provider's `groups` claim (another one with `ADMIN_GROUPS_CLAIM`), whose scope has to be in `OAUTH_EXTRA_SCOPES`. The page shows which groups the provider reports for your own account
- **Admin**: The audit log names the mail account that opened each admin session and what let it in, and writes actions and their details in words
- **Admin**: The audit log can be searched and filtered by admin, action and outcome, and the filtered entries downloaded as CSV or JSON. Each download is logged
- **Admin**: "Administrator sessions" lists the open dashboard sessions and signs out the ones you select. Mail and identity provider sessions stay open
- **Admin**: Accounts and groups can get delegated access to the audit log and the dashboard sessions, with custom roles, access hours, a delegated access report to export and "Review delegated access" before grants are removed. "Your permissions across this installation" shows what the signed-in admin may do
- **Admin**: Under "Features and settings" the saved and the proposed policy can be compared for a user, domain or group, "Policy history" loads an earlier version into the editor, and "Estimate affected accounts" says how many accounts of a sample list a change reaches
- **Admin**: "Discovery cases" keeps cases with custodians and drafts of preservation requests, and "Retention preview" shows retention conflicts on metadata you supply, without changing any mail
- **Admin**: The Licence page installs a support licence from a licence file or an activation code and shows who it is for, until when, and how many active users this server counts. With a licence installed, the server checks in with the licence server once a day to pick up a renewed licence and report the active users and the version; `BULWARK_LICENSE_SYNC=off` stops that, and `LICENSE_DATA_DIR` sets where the licence is kept (`./data/license` by default). Every feature works without a licence
- **Admin**: "Fonts" in Admin > Branding lists font files on your site that themes can name by family, also with `THEME_FONTS` (#1277, thanks @chodid and @RobinSchuerer)
- **Admin**: The organisation signature can ask users for a title before and after their name, and `{full_name}` puts both around the name (#1982, thanks @rsmehlik)
- **Admin**: The admin console's navigation and frame are in the admin's language (#1957, thanks @HenockMkb and @RobinSchuerer)
- **Desktop app**: Settings says when an update wasn't installed because its signature couldn't be verified, and the running version keeps working
- **Embedding**: Bulwark in a frame tells the parent page which page it shows and the inbox's unread count, with the `navigation` and `unread` messages (#2035, thanks @hawk-am)
- **Translations**: Slovenian (#2039, thanks @thehijacker)
- **Plugins**: Plugins can search mail with totals, read state, tags and a count mode (`api.email.query`), read the message list on screen (`api.email.getListView`), take back a task they deleted (`tasks.undoDelete`), open a task from any page, and check for an open admin session and open their own admin page (`api.admin.hasSession`, `api.admin.openConfigPage`)
- **Plugins**: A plugin that added an address to the account on the mail server can reload the sender addresses (`api.identities.refresh()`, with `identity:read`), so the composer offers the new address right away. A plugin's entry in Settings shows its name in the app's language when the plugin's `locales` translate it
- **Plugins**: Plugins can add results to the Files search bar (#2059, thanks @cameronchittick)

### Fixes

- **Sign-in**: Safari signs out too after the mail server refuses the password, and the app waits before asking again when the mail server answers 429 (#1966, thanks @ghozty)
- **Sign-in**: With only SSO on the login page, "Sign in again" on an account that signed in with a password opens the password form with its name filled in and the cursor in the password field, where password sign-in is still allowed (#2019, thanks @ibayue)
- **Sign-in**: After a sign-out at the session's maximum hours, SSO signs straight back in, and an embedding page learns why the session ended (#2015, thanks @musu)
- **Sign-in**: An OAuth sign-in survives a reload while its token renewal is rate limited, "Remember me" follows the account signed in through the identity provider, and switching to an account that can't connect stays on the current one
- **Mobile app**: Paired iPhones keep showing the sender and preview in notifications after their access token renews (#2002, thanks @l4kr)
- **Mobile app**: A paired phone that lost a token renewal gets the new tokens once more for two minutes (#1960, thanks @zaakiy)
- **Server**: The login page loads when the telemetry folder isn't writable, for example on a volume owned by another user
- **Server**: Requests to the mail server keep to its limit of parallel requests, and what you wait for goes ahead of background work and downloads. A request the server refused for that limit is sent again instead of being lost
- **Connection**: A request that never reached the server says the server isn't answering, in your language, and a lost connection shows within 30 seconds
- **Mail**: The message list shows readable text for HTML mail previews, also in folded messages of a conversation (#1991, thanks @bvdcode)
- **Mail**: Ctrl/Cmd+A selects all messages only from the message list; in the reading pane and in fields it selects text (#1993, thanks @felixzieger and @kolinabir)
- **Mail**: The message list loads the next page when deleting or moving messages one at a time leaves it empty (#2036, thanks @dealerweb)
- **Mail**: The open folder loads again after a rate-limit pause, and a list that fails to load offers Retry (#2104, thanks @rev2ret)
- **Mail**: The Move list closes when the pointer rests on another menu entry while its filter is empty (#2024, thanks @dealerweb)
- **Mail**: Unstarring a conversation row takes the star off every message in it (#1985, thanks @chutescarabee7)
- **Mail**: Deleting a single message from its menu in a conversation keeps the rest of the conversation open (#2124, thanks @fm)
- **Mail**: Replying marks the conversation's earlier unread messages read too (#2005, thanks @chutescarabee7)
- **Mail**: The r shortcut opens an existing reply draft, as the Reply button does, and on an open draft it edits the draft (#2022, #2080, thanks @jowitte and @ktwu1997)
- **Mail**: Next and Previous in the reader step through the rows the list shows, as j and k do (#1904, thanks @mmomjian)
- **Mail**: A tag set from the reader sticks on a message that isn't in the loaded list (#2092, thanks @beja19)
- **Mail**: Every inline image shows in a message with more of them than the server takes requests at once (#2071, thanks @LMStone510)
- **Mail**: The AI verdict from Stalwart's `X-Spam-AI` header shows (#2106, thanks @Kaan88)
- **Mail**: Sender logos and icons are found for domains under multi-level public suffixes such as fr.eu.org (#2151, thanks @basilebargibant)
- **Mail**: A folded quote in the reader hides its "On â€¦ wrote:" line too (#2030, thanks @pcatapan)
- **Mail**: Toasts stay where they are unless the quick reply box is in use, the same notice twice in a row shows once, and a toast you click keeps its countdown (#1976, #1977, thanks @l4kr)
- **Mail**: The storage ring shows on servers that list only the quota types asked for, such as Stalwart 1.2.3 (#1999, thanks @ghozty)
- **Mail**: Push keeps working in Firefox, and a stream that fails to open is tried again instead of leaving the app polling (#2003, thanks @chutescarabee7)
- **Mail**: A message opened from a link or a notification keeps the folder that was open when its own folder can't be loaded. Before, the list of the folder that was open showed under the other folder's name
- **Mail**: Switching accounts no longer leaves the previous account's list, counts, search, folders, sender addresses or reminders on the new one, also when their answers arrive late
- **Mail**: Folder, tag and unread counts stay right when a batch moves, deletes, reports as spam or marks read several messages of one conversation
- **Mail**: A move, delete, submission or dismissal the server refused, wholly or in part, shows as an error with the server's reason, instead of as done
- **Mail**: Conversation view shows a winmail.dat or an attached message as the reader does, no longer clips a mail sized to the full height, and hides broken pictures
- **Mail**: The reader tells a message that failed to load from one the server no longer has, and offers Retry or says you are offline. "Download all" shows as busy only on the message it was started on
- **Mail**: Leaving a search with Escape or an emptied search box shows the folder again, Escape closes the filter panel first, and the search text comes back in the box
- **Mail**: Dark mode no longer flashes a white page before it applies, and no longer asks a sender's server for a second copy of a picture
- **Mail**: Moving a large selection to another account no longer loses its last messages as not sent
- **Compose**: Send now keeps the delivery notification you asked for (#1987, thanks @EvgeniiMaslov)
- **Compose**: A Windows path in the link dialog says it can't be a link instead of inserting a link without an address (#1989, thanks @chutescarabee7)
- **Compose**: A table pasted from Excel keeps its row height (#2008, thanks @chutescarabee7)
- **Compose**: A resized image keeps its size when its draft or signature is opened again, and inserting an image or link into a signature no longer saves the address before the image is in it (#2033, #2034, thanks @loxK)
- **Compose**: A click on the signature puts the cursor at the end of your text, so the next key no longer replaces the signature
- **Compose**: A quick reply that failed or was undone after you moved on to another message is kept as a draft reply
- **Compose**: Keys typed in the composer stay when its own text arrives late (#2169, thanks @RobinSchuerer)
- **Compose**: A send whose connection broke after the message left is reported as unconfirmed instead of failed, and a send that never reached the server waits in the outbox as not sent. A retry that finds the device offline no longer queues a second copy
- **Compose**: Closing or discarding the composer while Send waits sends nothing, and edits made while Send waits go out with the message
- **Compose**: A reply from a Pro tab or a pop-out marks the message as answered once, after Undo is over, and archives the original as the mail page does
- **Compose**: Drafts keep tag and classification changes, a sender changed before closing, and attachments that finish uploading after the last save
- **Compose**: The signature stays above the quote when a reply switches between rich text and plain text, and the text signature is used when the HTML one is blank
- **Signatures**: A signature can be as long as the mail server allows, instead of 2047 bytes. When the server refuses one, the field says so (#2032, thanks @mttfire21)
- **Mountain View**: Quick actions sit in the middle of the row at every density, and compact rows show a verification code before the subject (#2018, #2031, thanks @mmomjian)
- **Mountain View**: A conversation opened again shows its newest message instead of a placeholder (#2010, thanks @chutescarabee7)
- **Search on top**: The sidebar can be resized (#2007, thanks @andreigae)
- **Pro**: The Pro interface no longer reloads every calendar while push is down (#2004, thanks @chutescarabee7)
- **Calendar**: The event editor follows the date format and first day of the week from the settings (#1824, thanks @madsmh and @Sqhao-O)
- **Calendar**: An event saved in a shared calendar keeps that calendar's colour, and saving an all-day event leaves the week view's hours where they were (#1970, thanks @chutescarabee7)
- **Calendar**: An event's own colour shows in a shared calendar that has a local colour (#2072, thanks @chutescarabee7)
- **Calendar**: An accepted invitation shows as answered when one of your group addresses is invited first (#1793, thanks @chutescarabee7)
- **Calendar**: A weekly series that repeats every few weeks keeps its earlier weekdays in the right week (#2103, thanks @cleoanka)
- **Calendar**: The saved event shows after the event editor closes (#2141, thanks @a-paul-paro)
- **Calendar**: Exported events keep their attendees' roles and a valid link (#1986, thanks @chutescarabee7)
- **Calendar**: Event ends and "1 day before" alerts stay right across clock changes, and every week of a series of multi-day timed events ends on time
- **Calendar**: A webcal link offers your calendar accounts, a cancelled event no longer offers a reply, and the week starts on its first day again after the editor beside it closes
- **Calendar**: With third-party traffic turned off by the admin, an address in the full event view no longer links to Google Maps
- **Calendar**: The week view shows the whole week in a 1280 px window, and month view names the month next to its first day
- **Tasks**: Timed tasks keep their time zone, so they no longer move by an hour on iPhones that sync over ActiveSync (#1974, thanks @piepmax)
- **Tasks**: Timed tasks show and edit in their own time zone (#2120, thanks @piepmax)
- **Tasks**: Date-only due dates show on their own day, and the task list opens and deletes the next open occurrence of a repeating task (#2138, #2135, thanks @sanitz)
- **Tasks**: Setting a repeating task's due date from its menu asks which occurrences to change
- **Contacts**: A contact group shows and mails members stored as addresses only, and lists every member when its cards carry an account or login prefix, as in the Pro interface and the desktop app (#1971, thanks @chutescarabee7; bulwarkmail/desktop#11, thanks @drpalmer68)
- **Contacts**: Search finds contacts by department, job title and address (#2070, thanks @chutescarabee7 and @jmichelsen)
- **Contacts**: Trusted Senders cards stay out of All, Uncategorized and the duplicates (#2108, thanks @HIY-BLN and @ktwu1997)
- **Contacts**: Renaming a category changes it on every card the signed-in accounts reach and says which ones kept the old name
- **Files**: Files changed elsewhere show as soon as the server reports them (#2087, thanks @DanArmendariz-CLOCworks)
- **Files**: A renamed file shows under its new name in Recent
- **Tags**: The tag picker offers no New tag while own tags are turned off (#2140, thanks @a-paul-paro)
- **Settings**: With Calendar or Contacts turned off by the admin, Settings > Notifications no longer shows calendar notifications and the reader no longer offers the contact card (#1984, thanks @Kubilzade)
- **Settings**: Settings > Notifications explains what to do when the browser can't reach its push service (#2082, thanks @jr551)
- **Settings**: With "No third-party traffic" on, a cold start waits for the full policy before turning Web Push on or off (#2128, thanks @mapski and @pingshengyanyuren-a11y)
- **Themes**: The theme you pick stays with your account, so the next person to sign in on the browser gets their own, and a theme's dark-mode rules apply from the first paint after a reload
- **Settings sync**: The reading width syncs with the mobile app
- **Accounts**: Switching accounts while the sender addresses reload in the background no longer gives the new account the old one's addresses
- **Lite**: Message links in Lite for Stalwart open the message instead of the inbox (#2111, thanks @tionis)
- **Admin**: The admin stays on the page they were on after changing the admin password
- **Plugins**: Plugins hear that a message opened when the next one opens after a move, archive or delete (#1975, thanks @marcfischer)
- **Plugins**: Plugins start after the app is reopened, also when the first request answers 401 (#2113, thanks @one57)
- **Plugins**: WKD key lookups go through the server, so key servers without CORS headers work (#2110, thanks @paulhenry46)
- **Plugins**: A plugin's dialog takes typing right after it opens (#2105, thanks @musu)
- **Plugins**: Plugin pages show in the rail from the first paint, the phone tab bar scrolls to the current one, and a message opens from a plugin page with several logins signed in (#2053, #2057, #2054, thanks @cameronchittick)
- **Accessibility**: Contacts and Calendar sidebar sections and row menus say whether they are open (#2049, thanks @cameronchittick)
- **Translations**: The Simplified Chinese strings still in English are translated (#2088, thanks @awe0io)
- **Addresses**: A domain with an `xn--` label that isn't valid Punycode is refused on every Node version (#2085, thanks @a-paul-paro)
- **German**: The web app sign-in and the folder name prompts use the formal address

## 1.22.2 (2026-12-02)

1.22.2 lets you pin folders as favourites, save searches from advanced search and save a message as a template. SSO now works from a web app on the iPhone Home Screen, and a tab left open after a password change no longer gets its address banned by the mail server. Accounts get colours that don't clash, the bell's entries open what they are about, and sidebar apps show when they are signed out. Lite shows the operator's sidebar apps and syncs settings with the mobile app.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@svenblum](https://github.com/svenblum)
- Anonymous

**Monthly**

- [@hvdhelm](https://github.com/hvdhelm)
- [@ehcoolguy](https://github.com/ehcoolguy)
- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **Mail**: "Add to Favourites" in a folder's menu pins the folder under Favourites at the top of the folder list, without moving it (#1965, thanks @chutescarabee7)
- **Mail**: "Save search" in advanced search keeps a search under Saved searches, where it can be renamed, updated and deleted. Saved searches sync per account (#1827, thanks @StefanSa)
- **Mail**: "Save as template…" in a message's menus saves the message as a template (#1908, thanks @motofix)
- **Mail**: A closed folder opens when dragged mail rests on it, so a subfolder can take the drop (#1952, thanks @fpauser)
- **Mail**: "Centered" is a new reading width, and "About 80 characters" now holds about 80 characters a line (#1879, thanks @l4kr)
- **Mail**: Each account gets a colour no other account has, and none gets red. With colour-blind-safe colours on, the account dots use that palette (#1968, thanks @crowbait)
- **Compose**: The header of a forwarded message is marked in the sent mail, so a signature added by the mail server or another client can tell where the forwarded part starts (#1921, thanks @jd82k)
- **Notifications**: Entries in the bell open what they are about and can be dismissed (#1929, thanks @alxdevv)
- **Calendar**: The +N button in the event popover shows every participant (#1940, thanks @chutescarabee7)
- **Calendar**: A calendar someone shared with you can be shared on when you hold the share right (#1939, thanks @chutescarabee7)
- **Sidebar apps**: A link in a mail to an inline app the admin set opens in the app's pane (#1923, thanks @HOLOEYE-JZ)
- **Sidebar apps**: An app's icon shows "!" when the app is signed out and "?" when its count can't be trusted (#1924, thanks @HOLOEYE-JZ)
- **Lite**: Lite shows the sidebar apps the operator set (#1947, thanks @yannickgranger)
- **Lite**: On Stalwart, the settings the mobile app shares sync through the account's metadata (#1967, thanks @AlphaJack)
- **Plugins**: Plugins can add buttons to the composer's formatting toolbar (#1936, thanks @chodid)
- **Plugins**: A plugin page's navigation entry can carry a count, and a plugin's dialog can open beside the calling frame or below a spot in it (#1931, #1922, thanks @HOLOEYE-JZ)

### Fixes

- **Sign-in**: SSO works from a web app on the iPhone or iPad Home Screen. The browser shows a six-digit code to enter in the app (#1267, thanks @Berndinox and @l4kr)
- **Sign-in**: "Sign in again" on the login page starts SSO when only SSO is allowed (#1934, thanks @devantler)
- **Sign-in**: After the mail server refuses the password, for example after a password change, an open tab stops sending requests for a minute, so the server doesn't ban the browser's address (#1966, thanks @ghozty)
- **Mail**: The address picked in the From list is used from the first click (#1942, thanks @soringabrielalbu)
- **Mail**: The Unified Inbox no longer shows another login's mail after a quick account switch (#1964, thanks @HIY-BLN)
- **Mail**: Delete works on the open message after the Unread filter dropped it from the list (#1958, thanks @druhdorfer)
- **Mail**: A conversation whose draft is in Trash loses its draft marker, and the draft is no longer offered on its message (#1950, thanks @GoeppertVB)
- **Mail**: Text copied from a message in dark mode is pasted in the message's own colours (#1948, thanks @ne0YT)
- **Mail**: A mail with its own dark background keeps one colour across the page with a narrow reading width
- **Mail**: The Play button on animated images works in Safari, and a paused animated image shows its still frame (#1926, #1927, thanks @RobinSchuerer)
- **Mail**: A folder list with hundreds of folders renders in batches (#1941, thanks @pirate)
- **Mountain View**: A reply draft shows on its message, and Reply opens it (#1937, thanks @jowitte)
- **Pro**: With several logins, opening a folder from the sidebar leaves the Scheduled view (#1944, thanks @fpauser and @yannickgranger)
- **Notifications**: A notification closes when its message is read in the app (#1930, thanks @maxwowpow)
- **Calendar**: The calendar view syncs to your other devices with the settings (#1953, thanks @piepmax)
- **Calendar**: Saving or deleting an event reloads only the changed account's events (#1857, thanks @jothoma1)
- **Tasks**: Ticking off a repeating task completes the right occurrence when the series changed on another device (#1949, thanks @sanitz)
- **Admin**: The admin password form opens from the sidebar (#1963, thanks @Havouza15)
- **Admin**: "No install prompt" also holds back the install prompt on the login page (#1959, thanks @HenockMkb)
- **Plugins**: Plugin actions in the menu of a message inside a conversation run (#1954, thanks @michaldobrajc)
- **Desktop**: Plugin pages and a plugin's top banner leave room for the window controls (#1938, bulwarkmail/plugins#55, thanks @HOLOEYE-JZ and @kdanielm)
- **German**: The web app sign-in and the folder name prompts use the formal address

## 1.22.1 (2026-11-29)

1.22.1 closes a sign-in gap with OAUTH_ONLY and checks links in mail the same way in Safari as in other browsers. Messages can be copied to another folder or a shared mailbox, a whole conversation can be deleted from the reader, and events get a confirmed, tentative or cancelled status. Shared calendars can stay hidden until you subscribe to them, contacts show their groups, and the composer pastes as plain text with Mod+Shift+V. Admins can set button colours per domain, turn off the notification prompt, and load privileged plugins from a host name of their own.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@svenblum](https://github.com/svenblum)
- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Sign-in**: With `OAUTH_ONLY` on (and no password link kept on the login page), the server refuses every sign-in with a password, not just the form: the password and TOTP login and an app password sent for the session context are refused too, so the identity provider is the only way in (GHSA-pgpj-r2xr-985r, thanks @dewet22)
- **Settings sync**: A stored password or app password counts for settings sync only while the mail server still accepts it. Revoking an app password at the mail server ends the settings access it signed in to within 15 minutes, without rotating `SESSION_SECRET` (GHSA-pgpj-r2xr-985r, thanks @dewet22)
- **Mail**: Links in mail go through the same checks in Safari as in other browsers: the link warning, the check of links to attached parts and plugins that check links. A link that was stopped opens a tab that says so (GHSA-6rf3-m93r-mrwg, thanks @RobinSchuerer)
- **Plugins**: With `PLUGIN_FRAME_SUBDOMAIN` set to one DNS label, privileged plugins load from `<label>.<webmail host>` instead of the webmail's own origin. That host serves only the privileged plugin frame, which runs only bundles the server signed for it. Point the name at the webmail and add it to its certificate before turning it on. Nothing changes while it is unset (GHSA-cfcp-6c77-mh65, thanks @iarsslen)
- **Calendar**: With `ICAL_ALLOWED_LOCAL_ORIGINS`, iCal subscriptions can fetch from the listed local addresses, such as a calendar server on the home network, and from no other local address (#1912, thanks @Nobody1902)

### Features

- **Mail**: "Copy to" in the message menu copies a message to another folder or a shared mailbox (#1888, thanks @bultester)
- **Mail**: "Delete conversation" in the reader's More menu deletes every message of the conversation (#1885, thanks @jothoma1)
- **Mail**: When you send from a shared mailbox's address, "Suggest recipients from shared mailboxes" also suggests people that mailbox has written to (#1887)
- **Compose**: "Request delivery notifications by default" turns on delivery notifications for every message you write, where the mail server offers them (#1883, thanks @000xxx)
- **Compose**: Mod+Shift+V pastes as plain text (#1890, thanks @jessekhach)
- **Calendar**: An event's status can be set to confirmed, tentative or cancelled in the event editor (#1909, thanks @madsmh)
- **Calendar**: "Hide shared calendars you haven't subscribed to" keeps calendars others share with you out of Calendar until you subscribe to them in the settings (#1731, thanks @chutescarabee7)
- **Contacts**: A contact's page lists its groups, and a group opens from there (#1881, thanks @andifromtheblock)
- **Admin**: "Button colours" on the Branding page set the button and highlight colours per domain, for light and dark mode (#1901, thanks @HenockMkb)
- **Admin**: "No notification prompt" under Organisation > Devices stops Bulwark from offering to turn on browser notifications. Users can still turn them on in Settings > Notifications (#1902, thanks @HenockMkb)
- **Lite**: On Stalwart, a `login_hint` link keeps its address on the way to the login page and starts the provider sign-in for it (#1860, thanks @jzck)
- **Lite**: On Stalwart, Lite starts inside another site's frame when the server sends a `frame-ancestors` policy that allows it (#1861, thanks @jzck)
- **Plugins**: The plugin side panel in Mail can be dragged wider or narrower (#1911, thanks @jowitte)

### Fixes

- **Mail**: With "Remote pictures through this server" on, pictures in quoted text, in the composer and in order cards load through the server too (#1872, thanks @loxK)
- **Mail**: The quoted text toggle works in Safari (#1892, thanks @RobinSchuerer)
- **Mail**: A held send on a server that files sent mail only once it goes out, such as the Gmail backend of legacy-proxy, no longer warns about a leftover draft (#1906, thanks @jowitte)
- **Mail**: Rescheduling a scheduled send keeps the day you picked, and a server that allows a shorter delay than it advertises gets its limit offered for the rest of the session (#1897, thanks @GoeppertVB)
- **Mail**: Sends are no longer held until reload after the plugin list failed to load once (#1895, thanks @pagatino-afk)
- **Mail**: Category tab unread counts update after deleting, archiving, marking read and Undo (#1891, thanks @Alien10140)
- **Mail**: Mail a rule moves out of Spam when it runs on existing messages is counted (#1900, thanks @l4kr)
- **Mail**: The tab title follows Gmail's format, and Rambox and Ferdium show the unread count (#1864, thanks @l4kr)
- **Search on top**: j and k step by conversation (#1904, thanks @mmomjian), and Edit and Send now in Drafts are readable (#1903, thanks @HenockMkb)
- **Pro**: A personal message opens in the tab it already has, and messages dragged onto Pro tabs keep their account (#1876, #1877, thanks @VasilisNtovolos)
- **Calendar**: Creating or deleting an event reloads only that account's events (#1857, thanks @jothoma1)
- **Calendar**: Accepting an invitation takes one click when the calendar hasn't loaded its dates yet (#1893, thanks @jothoma1), and an invitation that writes your address as MAILTO: shows as accepted (#1907, thanks @jothoma1)
- **Calendar**: Clicking the lower half of an hour starts the new event at half past (#1874, thanks @kdanielm)
- **Tasks**: Ticking off a repeating task completes one occurrence and keeps the series' dates, and the task list stays fast with long-running repeating tasks (#1889, thanks @sanitz)
- **Filters**: Stalwart's own rules run for every sender while an auto-reply for some senders doesn't answer (#1862, thanks @dealerweb)
- **Home screen**: iPhones show the branded icon on the home screen (#1914, thanks @jd82k)
- **Lite**: A view named without a locale opens on Stalwart (#1859, thanks @jzck)
- **Plugins**: A file a plugin opens shows over the plugin's own dialog (#1886)

## 1.22.0 (2026-11-25)

1.22.0 has team mailboxes: members of a group mailbox write notes beside a message, mention each other and assign mail. The composer gets a format painter, calendar events can carry files and be created from a message, and invitations can be forwarded. Admins can load remote pictures through the server, give Bulwark's server an internal URL to the mail server, and keep a server for extra accounts only. Bulwark is now available in Swedish.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@svenblum](https://github.com/svenblum)
- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@jnk0](https://github.com/jnk0)
- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Server**: Next.js is updated to 16.4.6, which fixes seven moderate advisories, among them GHSA-pc58-hwjq-p385 (#1835, thanks @dealerweb)

### Features

- **Team mailboxes**: Members of a shared group mailbox can write notes for the team beside a message, mention each other with @, assign messages and mark them done, with Open, Assigned to me, Mentions me and With notes filters. A message can be assigned to several people; who has it shows under the subject with Assign and Done, a note line sits above the reply box, and mentioning someone in a note assigns the message to them. A mention reaches the member as a notification, also as a push. Admins turn it on under Admin > Team mailboxes, for everyone or per domain or group. Notes are kept in a "Team notes" folder of the group mailbox that Bulwark doesn't list. The Team inbox plugin steps back once it is on
- **Mail**: "Archive after replying" in Settings > Composing archives a message in the Inbox once your reply or forward is sent. It is off by default (#1514, thanks @robertdoneill)
- **Mail**: "Create event…" in the message menu opens a new calendar event with the message's subject and a link back to the mail (#1579, thanks @sandrobraendli)
- **Mail**: With "Remote pictures through this server" in Admin > Features and settings, the server fetches the remote pictures of a mail and passes them on, so senders see the server instead of the reader's IP address (#1021, thanks @loxK)
- **Mail**: The composer shows the account a message is sent from, and asks before a reply goes out from another account than the one the message came to (#1666, thanks @chodid)
- **Mail**: "Regular without avatars" is a new list density in Settings > Appearance (#1840)
- **Mail**: Message rows can be swiped on a touch screen at any width, such as a tablet in landscape (#1831, thanks @skug67)
- **Mail**: An attachment can be saved to Files from the conversation view too (#1852, thanks @amas01)
- **Mail**: Under "Include group inboxes" in the unified mailbox settings, single shared mailboxes can be left out of the unified mailbox. They stay in the sidebar (#962, thanks @compuvidy)
- **Folders**: "Hide unsubscribed folders" in Settings > Folders & tags takes folders you unsubscribed from, here or in another app such as Thunderbird, out of the sidebar. Each folder can be shown or hidden there, and "Hide from sidebar" is in the folder menu (#1398, thanks @schickel007)
- **Compose**: The format painter in the toolbar copies the formatting at the selection (bold, italic, underline, strikethrough, colour, background colour and font size) and applies it to the next selection. A double click keeps it on for every selection after that, until Escape (#1592, thanks @ibayue)
- **Compose**: With "Always show emails in light mode" on, the composer is a light page in dark mode too (#1521, thanks @TheBigS1981)
- **Compose**: The link dialog accepts addresses with spaces and sends them as %20 (#1856, thanks @chlw)
- **Identities**: An address with "Offer for new mail" off is used only to reply to mail sent to it and stays out of From for new messages (#1673, thanks @chodid)
- **Identities**: An address can use the signature of another address instead of its own (#1190, thanks @mmomjian)
- **Identities**: A new masked address can be created on a domain you choose (#1703, thanks @passibe15)
- **Filters**: Rules a mail host manages outside Bulwark keep running next to your filters, and the filters page lists them read-only as "Server rules" (#1276, thanks @shukiv)
- **Calendar**: Events show their attached files, and files can be added and removed in the event editor (#1597, thanks @phaudenschild-sketch)
- **Calendar**: "Forward…" sends a meeting invitation on to someone else. The organizer sees that the reply comes from someone who wasn't invited and can add them to the meeting (#1797, thanks @chutescarabee7)
- **Calendar**: The sidebar lists the invitations you haven't answered yet (#1669, thanks @bentuna)
- **Calendar**: "Default event length" in Settings > Calendar sets how long a new event is (#1318, thanks @kdanielm)
- **Tasks**: Subtasks show under their parent task, and "Add subtask…" adds a new one (#1048, thanks @Noneangel)
- **Files**: "Download to a folder…" saves a folder from Files into a folder on your computer, without a zip. Zipping a folder is faster, as photos, videos and archives are stored as they are (#1810, thanks @madsmh)
- **Sharing**: "What you share" lists every folder, calendar and file you share with who has it, and you can stop sharing one from there (#1171, thanks @PoltoS)
- **Directory**: The directory can show only people or only groups (#1600, thanks @diegonix)
- **Notifications**: Push notifications show a cut-out mark in the Android status bar instead of a solid blob. Admins can set their own with "Notification badge" in Admin > Branding, or `NOTIFICATION_BADGE_URL` (#915, thanks @bitfactory-dk)
- **Admin**: A JMAP server can have an "Internal URL" in Admin > Server > JMAP servers. Bulwark's server uses it for its own requests to the mail server, while browsers keep the public one (#1294, thanks @camerony)
- **Admin**: A JMAP server marked "Only as an extra account" isn't offered on the sign-in page. Users add it next to their main account, for example a legacy-proxy for their external mailboxes. With `LOGIN_GRANT_SECRET` set in Bulwark and in the legacy-proxy, the proxy takes new addresses only from signed-in Bulwark users (#1687, thanks @chodid)
- **Admin**: The proofreading notice can be worded per language in Admin > Proofreading (#1836, thanks @TheKusja1)
- **Admin**: Addresses and networks in `LOGIN_RATE_LIMIT_ALLOWLIST` skip the cap on failed sign-ins, for offices and proxies where many users share one address (#1295, thanks @dealerweb)
- **Lite**: A Lite deployment can add its own themes as files: `themes.json` next to `policy.json`, and `themes/<id>/theme.css` for each theme (#1582, thanks @beja19)
- **Translations**: Swedish (#1875, thanks @niklasohrmer)
- **Plugins**: A credential with `appPassword` lets the server make an app password on the mail server when the user connects the plugin. It is limited to the permissions the manifest lists, the connect dialog shows what it can do, and the plugin never sees it (#1525, thanks @HOLOEYE-JZ)
- **Plugins**: `api.http.eventSource` subscribes to Server-Sent Events from one of the plugin's allowed origins and reconnects by itself. It needs `http:fetch` (#1825, thanks @HOLOEYE-JZ)
- **Plugins**: `api.search.showMessages` shows up to 200 messages the plugin found as the mail list, under a chip with the plugin's label (#954, thanks @aspuru)
- **Plugins**: The `onSenderResolve` hook shows another sender than From in the list and the reader (#633, thanks @tstreule)
- **Plugins**: Inline sidebar apps stay loaded when you move between pages, and the unread count an app reports with a `bulwark:app-badge` message shows on its rail icon (#1546, thanks @HOLOEYE-JZ)
- **Plugins**: With settings sync on, whether a plugin is on, its settings and what it stores with `{ sync: true }` are the same in every browser of the account (#1327, thanks @ovizii)
- **Plugins**: Plugins can archive and move mail of shared and team accounts (bulwarkmail/plugins#39)

### Fixes

- **Accounts**: An extra account whose session can't be restored stays in the account list with "Sign in again" and keeps its offline mail. A mail server outage no longer signs it out (#1444, thanks @yontani)
- **Sign-in**: Automatic SSO keeps working in a tab that signed in or out before (#1819, thanks @musu)
- **Security settings**: App passwords can be created on Stalwart 1.2 when the sign-in token holds less than the account (#1853, thanks @tvaril)
- **Filters**: On Stalwart 1.2, which keeps the auto-reply in a script named "managed", filters and the auto-reply work together. A reply set before the update moves over with the next save (#1849, thanks @dealerweb)
- **Sender check**: The result of a trusted server that writes it above its own Received line, such as GMX, is shown (#1841, thanks @chodid)
- **Mail**: Mail text stays light in dark mode with Reduce motion on (#1832, thanks @mmomjian)
- **Mail**: Each message of a conversation has View source in its menu (#1842, thanks @VasilisNtovolos)
- **Mail**: Long attachment names keep their end visible in the reader and use the whole tile until it is hovered
- **Mail**: A message's style block no longer shows as text when its remote pictures are blocked
- **Pro**: `in:trash` and `in:junk` in global search show only mail from that folder, and skip accounts without one (#1855, thanks @VasilisNtovolos)
- **Mountain View**: The cursor moves to a ticked row at once instead of after the message loads (#1847, thanks @mmomjian)
- **Themes**: A selected unread row keeps its colour under Aurora Glass, and read and unread rows are easier to tell apart there (#1574, thanks @JGJ52)
- **Themes**: The admin's default or forced theme shows on the sign-in page of a new browser (#1846, thanks @kloud-ai)
- **Calendar**: Hidden calendars stay hidden after signing out and in other browsers (#1845, thanks @jothoma1)
- **Calendar**: Calendar subscriptions refresh on schedule on every page, not only while the calendar is open (#716, thanks @madsmh)
- **Calendar**: Answering an invitation that names one of your own addresses as organizer no longer sends it on to its guests (#1797, thanks @chutescarabee7)
- **Calendar**: Saving a series from one occurrence no longer says it is no longer available, and dragging an occurrence with "This and all following" starts the rest of the series at the new time
- **Calendar**: Event colours that other calendar apps write as colour names show, calendar notices show their whole text in the bell list and toasts (#1834, thanks @madsmh), "Tomorrow" follows the display time zone (#1851, thanks @VasilisNtovolos), and a week that fits the pane has no empty scrollbar under it
- **Tasks**: A task reminder counts from the due date, so it fires on phones and moves with the task (#1828, thanks @sanitz). A repeating task with a start date repeats from its start, as on phones and in CalDAV clients, and ticking it off moves it to its next start (#1850, thanks @sanitz)
- **Contacts**: Blank categories written by iOS are hidden (#1826, thanks @njayasathya)
- **Admin**: List settings in the policy defaults, such as the attachment reminder's keywords, apply to users who never changed them (#1672, thanks @chodid)
- **Settings sync**: The mail list keeps working when synced settings carry a list density this version doesn't know
- **Offline**: The browser starts offline without a visit to the start page first (#1626, thanks @chodid)
- **Plugins**: Row badges stay with their own message when messages of different accounts share an id (#1838, thanks @alyyousuf7)

## 1.21.3 (2026-11-20)

1.21.3 has a new rule dialog that shows what a rule catches and can apply it to existing mail, dark mode for HTML mail that follows the theme, and an availability grid for meetings. Compose floats over the message list, replying marks a message as read, and settings sync with the mobile app. The sender check now trusts only the receiving Stalwart; admins with a filtering gateway can list it under Admin > Server > Sender check.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@svenblum](https://github.com/svenblum)
- [@systemflair](https://github.com/systemflair)
- Anonymous

**Monthly**

- [@Balestrino](https://github.com/Balestrino)
- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Sender check**: The sender check, sender logos, invitation trust and booking cards use the Authentication-Results header only when the receiving Stalwart wrote it. Headers other servers wrote, often the sender's own, give no verdict: no warning and no pass. To use the results of another server, such as a filtering gateway in front of Stalwart, Gmail or an IMAP server behind legacy-proxy, list it under "Trusted mail servers" in Admin > Server > Sender check, or in `TRUSTED_AUTHSERV_IDS`. Its results count only when they are the newest in the message (#1740, thanks @honzup; #1590, thanks @guisea)
- **Server**: The request bodies the server holds in memory at once are capped by `REQUEST_BODY_BUDGET_MB` (128 by default, 0 for no cap). Past the cap a request is answered 503 before its body is read, so connections that start a large upload and never finish it can no longer use up the server's memory. Bodies up to 64 KB don't count (#1717, thanks @kah-ja)
- **Admin**: Signing out of the webmail ends the admin session that was opened through it (#1718, thanks @snvakula)

### Changes

- **Compose**: On a computer, Compose floats over the bottom corner of the message list and folds to a round button while the list scrolls. Settings > Appearance > Compose button puts it back at the top of the folder sidebar, or at the top of the navigation rail, where it opens the composer from the other apps too. Phones, Pro and Mountain View keep their own buttons
- **Mail**: A message you reply to or forward is marked as read, also when messages are never marked as read on opening. Turn this off with "Mark as read after replying or forwarding" in Settings > Reading (#1756, thanks @chutescarabee7)
- **Calendar**: New all-day events start as free and timed ones as busy, also from the quick editor (#1684, thanks @chutescarabee7)
- **Docker**: The image runs on Node 26, and the Lite image on nginx 1.31

### Features

- **Filters**: The rule dialog reads as one sentence ("If all of these conditions apply"), with numbered conditions and a checklist of actions that each carry their own folder, tags or address. While you type, it counts and lists the mail the rule already matches. On save, Apply to runs the rule on the Inbox or the message's folder, or on all received mail. It never forwards or rejects old mail, asks before a rule that discards moves mail to Trash, and leaves out Sent, Drafts, Trash and Spam. Run rules in the folder menu works the same way (#1737, thanks @l4kr)
- **Filters**: Rules can check Delivered to, the address the mail server delivered the message to. Such rules work on new mail only (#726, thanks @Laurendus)
- **Filters**: "Add <sender> to a rule" in the message menu adds the sender to a rule that lists senders or matches any of its conditions (#1713, thanks @maicardi)
- **Mail**: Dark mode puts HTML mail on the theme's own colours instead of a fixed near-black. Bright brand colours are dimmed in their hue, text is adjusted until it is readable, and dark logos are turned light where possible. A sender's dark card or table-built signature keeps its look (#1725, thanks @l4kr; #1722, thanks @kiskaserver)
- **Mail**: With Reading width set to about 80 characters, the open message sits in a centred card as wide as the text, also in Mountain View conversations (#1690, thanks @l4kr)
- **Mail**: Mail and files that you delete, archive, move or restore fade out where they were while the rows below close up, and come back on Undo. Reduce motion turns this off (#1734, thanks @l4kr)
- **Mail**: Received mail marked as important shows "High importance" in the list and the reader, and mail marked as unimportant shows "Low importance" (#1809, thanks @chutescarabee7)
- **Mail**: A conversation where you started a reply shows Draft in the list (#1798, thanks @chutescarabee7)
- **Mail**: Edit as new opens a sent message in the composer as a new message, with its sender, recipients, subject, text and attachments (#1781, thanks @muelli)
- **Mail**: Tagging a conversation from its row tags every message in it (#460, thanks @amas01)
- **Mail**: "No tags" in the search filters, or `is:untagged` in global search, finds mail without tags
- **Mail**: "Show tags in the list" in Settings > Message list hides the tag badges in the list (#1657, thanks @tobiasge)
- **Mail**: Compact and extra compact rows show only the paperclip for attachments, so they stay on one line (#1706, thanks @mmomjian)
- **Mail**: "Unread messages shown" in Settings > Message list sets how many messages, from 5 to 50, the Unread first inbox shows above the rest, and Newer unread and Older unread page through them (#1705, thanks @mmomjian; #1791, thanks @chutescarabee7)
- **Mail**: "Double-click a message" in Settings > Reading can open a message in a new window (#1814, thanks @chutescarabee7)
- **Mail**: "Find emails from" is in the message list menu in every layout (#1645, thanks @vasilueff)
- **Mail**: A quote followed by more reply text or a signature can be folded with ••• too (#1765, thanks @pcatapan)
- **Folders**: A folder you created has "Empty folder…" in its menu. It moves every message in it to the Trash, or deletes them for good if you chose permanent deletion (#1785, thanks @IntExCZ)
- **Folders**: "Empty trash (all accounts)" also empties the Trash of shared accounts you may delete from, and names the shared accounts it empties and the ones it keeps (#1738, thanks @skug67)
- **Folders**: All Trash and All Junk show no count when no account's Trash or Junk shows one (#1691, thanks @mmomjian)
- **Tags**: "Sort A–Z" in Settings > Tags puts the tags in alphabetical order once (#1075, thanks @BlackAlpha700)
- **Compose**: File in folder in the composer of a reply or forward moves the reply and the message it answers to the folder you pick once it is sent
- **Compose**: "Quoted text in replies" in Settings > Composing opens replies with the quoted text expanded (#1800, thanks @chutescarabee7)
- **Compose**: Tab goes from the recipient fields straight to the text when the subject is already filled (#1801, thanks @chutescarabee7)
- **Compose**: On wide screens, Contacts, Cc and Bcc sit next to the To field (#1758, thanks @soringabrielalbu)
- **Compose**: Tables pasted from Excel and WPS keep their cell colours, fonts and column widths, also in the sent mail, and stay readable in the dark composer. The table menu has a Cell background colour, and Toggle header row works on pasted tables (#1580, thanks @ibayue)
- **Compose**: A mailto: link with In-Reply-To and References keeps the reply in its thread (#1732, thanks @fred-bloggs)
- **Compose**: The attachment reminder knows more German phrasings (#1672, thanks @chodid)
- **Uploads**: An upload the server refused because of too many uploads says so and when to try again (#1782, thanks @mirlos-ab)
- **Files**: The file and attachment preview prints images, text, Markdown, HTML attachments and attached messages, not only PDFs
- **Calendar**: The event editor sets Show as (Busy or Free) and Visibility (Public, Private or Hidden), which decides what people you share the calendar with see (#1712, thanks @mmomjian)
- **Calendar**: Availability… in the event editor shows the attendees' busy times side by side, and the event can be dragged and resized on that grid. Attendees can be marked required or optional, and optional attendees' busy times don't count (#1751, #1753, thanks @chutescarabee7)
- **Calendar**: An event in someone else's calendar can be organised on behalf of its owner (#1761, thanks @chutescarabee7)
- **Calendar**: Dragging or resizing an event with attendees asks first. The organizer moves it and notifies the attendees; an attendee moves only their own copy (#1752, thanks @chutescarabee7)
- **Calendar**: The event editor can be expanded into a large dialog (#1757, thanks @soringabrielalbu), warns when the event overlaps another one (#1685, thanks @chutescarabee7) and can give a single event its own colour (#1668, thanks @jothoma1)
- **Calendar**: Month, week and day tiles show the event's location (#1686, thanks @chutescarabee7). The event popover shows the whole description, and the description field in the editor is taller (#1777, thanks @chutescarabee7)
- **Calendar**: "Copy to calendar…" copies an event from a subscribed or read-only calendar into one of your own (#1513, thanks @sandrobraendli)
- **Tasks**: "Tasks as their own app" in Settings > Calendar gives tasks an icon in the app bar, with All, Pending, Overdue, Completed and the task lists in its sidebar. It is off by default (#1698, thanks @madsmh)
- **Tasks**: A task with a due date can repeat daily, weekly, monthly, yearly or by a custom rule (#1647, thanks @sanitz)
- **Contacts**: The contact form suggests organisation names you already use (#1697, thanks @spysz), and a phone number can have a custom type (#1807, thanks @rajil)
- **Settings sync**: With settings sync on, settings sync with the Bulwark mobile app through the account's private Inbox metadata, on servers that offer it. A setting changed in the app shows up in the webmail and the other way round. Admin defaults and locked settings still apply, and when the account replaces settings you picked in this browser, a toast offers to keep this browser's
- **Notifications**: The installed app's badge updates on a push while the app is closed (#1516, thanks @palodno-arch)
- **Admin**: Default sidebar apps can be set per domain or group in Admin > Features and settings. A scope's list replaces Everyone's (#1806, thanks @cameronchittick)
- **Login**: With "Forgot password URL" in Admin > Branding, or `LOGIN_FORGOT_PASSWORD_URL`, the login page shows a "Forgot your password?" link under the password field (#1763, thanks @christopherq)
- **Plugins**: `ui.showNotice` shows one of the plugin's frames as a notice in the toasts' stack, with the plugin's name and a close button. It needs the new `ui:notices` permission (#1815, thanks @HOLOEYE-JZ)
- **Plugins**: A search with plugin results reads as two sections with their own headings. A click on a heading gives that section the whole height, and the edge between them drags both ways (#1775, #1776, thanks @HOLOEYE-JZ)
- **Plugins**: The plugins' side panel opens beside a plugin page too (#1648, thanks @HOLOEYE-JZ)
- **Plugins**: Plugins can pick the From identity of replies and quick replies (#1694, thanks @Kaan88), read the size of the Unread section, and use the archive-restore icon (#1741, thanks @mmomjian)

### Fixes

- **Notifications**: Saving a draft no longer sends a "New mail" push notification on Stalwart 1.0.3 and later, and a push that names no new mail stays silent when its preview fails (#1650, thanks @arnauda-gh)
- **Sign-in**: An access token that ran out, for example while the app was in the background, is renewed before the next request or upload goes out. A burst of refused requests could get the address banned at the mail server (#1720, thanks @mmomjian; #1723, thanks @wmcparla)
- **Sign-in**: When the mail server refuses a sign-in before checking the two-step code, the login page says so instead of calling the code wrong (#1750, thanks @yusren)
- **Settings sync**: Settings sync works for users who sign in with an alias (#1643, thanks @zachary-sunforge)
- **Identities**: A newly added account no longer takes another account's default sender (#1644, thanks @soringabrielalbu), and a new message starts from the primary identity when "Reply from the address it was sent to" is on (#1711, thanks @svenblum)
- **Settings**: Adding a public key and turning on encryption at rest work on Stalwart 1.0.2 and later, and the key in use is named in your language (#1708, thanks @iarsslen)
- **Compose**: "Search the server" in recipient suggestions searches the Sent folder of the account you write from (#1728, thanks @lucamzanon)
- **Compose**: + Variable in the template dialog shows its list (#1642, thanks @mmomjian), and the attachment reminder ignores the signature (#1812, thanks @VasilisNtovolos)
- **Compose**: Forwarding from a shared mailbox keeps the attachments and inline images (#1794, thanks @VasilisNtovolos)
- **S/MIME and PGP**: Signed and encrypted mail keeps Reply-To, the read receipt request, priority, delivery notifications and required TLS (#1805, thanks @kah-ja). A scheduled message with a certificate or signature file attached is no longer taken for S/MIME, so Cancel and edit brings it back as a draft (#1804, thanks @kah-ja)
- **PGP**: Keys published through WKD are looked up at the address the standard gives, so keys from providers such as proton.me are found (#1774, thanks @rafiwicht)
- **Mail**: Marking a conversation read or unread from its row marks every message in it (#1683, thanks @chutescarabee7)
- **Mail**: Refresh updates the list in place instead of blanking it (#1716, thanks @mmomjian), and switching folders shows placeholder rows instead of a spinner
- **Mail**: The reader and the conversation show when a message arrived, as the list does (#1699, thanks @Area128)
- **Mail**: The address menu closes on a click outside it or when another message opens (#1646, thanks @vasilueff)
- **Mail**: A meeting reply shows as a reply, without the sender warning, the answer buttons or the update number (#1688, thanks @fridahjelm; #1755, #1816, thanks @chutescarabee7), and the invitation banner is reset when you open another message (#1811, thanks @VasilisNtovolos)
- **Mail**: Marking many messages as read updates the open message, keeps its error message after you move on, and stays with the account it started in (#1656, #1689, thanks @VasilisNtovolos). Undoing a tag change brings the folders' unread counts back (#1700, thanks @VasilisNtovolos)
- **Mail**: The conversation view no longer pads every table cell, so table-built signatures and newsletters keep their spacing (#1722, thanks @kiskaserver)
- **Mail**: Swiping a mail row holds the list still on touch screens (#1747, thanks @l4kr)
- **Trash**: Mail selected in the unified Trash is deleted for good instead of moved to the Trash again (#1738, thanks @skug67). Empty Trash keeps going past a message the server refuses, keeps the messages it didn't delete, and updates the counts (#1773, thanks @VasilisNtovolos)
- **Shared mailboxes**: Scheduled is listed once (#495, thanks @vancanhuit)
- **Mountain View**: The cursor moves to the row ticked last and stands out from ticked rows in the light theme, an open message's subject has no scroll bar, an agenda event's card opens where it was clicked, an unfolded conversation message shows the same recipients line and details as the open one, and the total message count setting is hidden, as it did nothing there (#1701, #1702, #1704, #1715, #1744, #1692, thanks @mmomjian)
- **Keyboard**: Shortcuts follow the letter a key types on Colemak, Dvorak and AZERTY, also Option+Shift shortcuts on a Mac (#1714, #1719, thanks @zaakiy)
- **Filters**: Body conditions do what they say: "does not contain" no longer acts on mail that contains the text, and "starts with", "ends with" and "matches" no longer act as "contains". Rules saved before are written correctly the next time any rule is saved (#1735, thanks @l4kr)
- **Filters**: Rules on List-Unsubscribe and other headers that aren't text can be applied to existing messages (#1710, thanks @svenblum)
- **Calendar**: An event's location reaches the guests' calendars (#1674, thanks @KishenG)
- **Calendar**: A group's calendar is listed once when two signed-in logins are members of the group (#1676, thanks @alyyousuf7)
- **Calendar**: Invitations in a shared calendar show and are answered as its owner (#1760, thanks @chutescarabee7)
- **Calendar**: An occurrence moved to another day shows at its new time (#1746, thanks @andrzejwp)
- **Calendar**: Events on earlier days stay in the top row of the month view next to a new event (#1759, thanks @Aclz). The calendar stays on the same days when you go back to its Pro tab (#1762, thanks @chutescarabee7), the view picked in one tab stays with other tabs open (#1727, thanks @jothoma1), and hidden calendars and the view are kept when an expired session signs back in (#1790, thanks @chutescarabee7)
- **Contacts**: Deleting a contact removes it from other cards' related contacts, and a related contact that no longer exists can be removed (#1707, thanks @spysz). A birthday stored as a timestamp shows on its own day west of UTC (#1726, thanks @wmcparla)
- **Themes**: The admin's default theme applies to new users also when it arrives after sign-in, and the login fields read left to right in right-to-left languages (#689, thanks @xhzeem)
- **iPhone and iPad**: A file iOS can't preview, such as the ZIP from Download all, goes to the share sheet, where Save to Files works (#1742, thanks @shukiv)
- **Plugins**: The Translate plugin reaches the translation service again (#1786, thanks @cameronchittick)
- **Offline**: Offline start works from a page the server redirected to its language, and the release image tags without a language suffix no longer pick up the build that puts the language in URLs (#1626, thanks @chodid)
- **Docker**: The image build gives Next a 4 GB heap, so it builds on machines with 8 GB of memory (#1510, thanks @alyyousuf7)
- **Translations**: Portuguese is consistent Brazilian Portuguese (#1739, thanks @ArraisFilho)

## 1.21.2 (2026-11-13)

1.21.2 has the fixes from a security review of sign-in, multi-account actions, plugin installs, themes and the deploy files. Admins should read Breaking Changes before updating: a shared store needs a password, the repository's compose file publishes port 3000 on 127.0.0.1 only, and single sign-on with several sign-in servers checks each provider's issuer. The release can also group the message list under date headers such as Today, Yesterday and Last week, lets you rename an attachment before you send it or save it, and gives tags any colour. Shared accounts can be put in any order in the sidebar, the desktop app can keep more than 2 GB of attachments offline, and repeating tasks show on every day they are due in the calendar. Admins can pick the tags new users start with, name mail accounts that get into the admin dashboard like a Stalwart admin, and keep the account directory to the organisation's own domains.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous
- [@bultester](https://github.com/bultester)

**Monthly**

- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Breaking Changes

- **Several instances**: Bulwark refuses a shared store address (`REDIS_URL` or `REDIS_URL_FILE`) without a password and doesn't start serving until it has one: every page answers 503 with the reason and the setting to change. Set a password on the store, or `SHARED_STORE_ALLOW_NO_PASSWORD=true` if only your replicas can reach it (GHSA-wv93-3w8m-44vc)
- **Kubernetes**: The manifests stop the store without `VALKEY_PASSWORD` and the webmail without `SESSION_SECRET`, with a message in the pod log. Only the Bulwark pods may connect to the store (a NetworkPolicy), and no pod mounts a service account token (GHSA-wv93-3w8m-44vc)
- **Docker**: The repository's `docker-compose.yml` publishes port 3000 on 127.0.0.1 only, for a reverse proxy on the same machine; point nginx at `proxy_pass http://127.0.0.1:3000`. Write `"3000:3000"` to reach it from other machines
- **Single sign-on**: With more than one sign-in server (several providers in the server list, a list beside a configured server at another address, custom servers allowed, or the desktop app), each provider's metadata must name, as its issuer, exactly the address it was discovered at. When the provider isn't the mail server, or the webmail reaches the mail server by an internal address, set the issuer URL: `oauth.issuerUrl` on the server's `jmapServers` entry, or `OAUTH_ISSUER_URL` (admin setting `oauthIssuerUrl`) for the configured server. Until then SSO through that server stops and the login page says the provider isn't set up correctly. An install with one sign-in server keeps working and logs once which issuer it found
- **Admin**: Only superusers of the main mail server (JMAP server URL) can open the admin dashboard as Stalwart admins. For another server on the sign-in list, turn on "This server's superusers may open the admin dashboard" in its entry, or set `"adminAccess": true` in `JMAP_SERVERS`. Until then, its admins sign in with the admin password (GHSA-w9cm-24r9-3mq6)

### Security

- **Sessions**: The maximum session length is enforced by the server too. Past it, every route that uses the stored sign-in refuses it (mail, files, push, settings sync, the account archive, plugin approval requests), renewing a provider token is refused, and office editors opened in that session stop working, also in a browser left open or closed without signing out. Sessions from before the update count from when the server first enforced the limits (GHSA-c4wh-3943-pqfr)
- **Sign-in**: A refresh token is renewed and revoked only at the server that issued it, and a sign-in to a server the user typed is renewed there and nowhere else. Turning off custom servers (`allowCustomJmapEndpoint`), or removing a server from the server list, signs its users out at their next renewal (GHSA-xfhq-ghjr-5mvf)
- **Sign-in**: Single sign-on completes only with the provider it was sent to: the issuer a provider names in its answer is checked against the issuer its metadata names, and a callback that repeats its code, state or issuer is refused. The desktop app shows the password page in the system browser for a typed server whose metadata names another issuer (GHSA-xfhq-ghjr-5mvf)
- **Sign-in**: Token answers, request bodies and stored sign-in records no longer reach the server log
- **Settings sync**: Synced settings of users who sign in with an access token and a user name without a domain are kept under their full address, so two such users with the same name on one server no longer share them. An older copy kept under the short name is no longer read; an admin can delete it from the settings directory (`SETTINGS_DATA_DIR`, by default `data/settings`), where it is the file `<sha256 of "name:server URL">.enc` (GHSA-4w85-7mp8-f37h)
- **Multi-account**: Every action on a message, contact, event or task goes to the login and account it was read from, or doesn't happen: Pro tabs, message windows, search preview, read receipts and unsubscribe mails, invitations, Archive, tags, drag and drop, dropped message files, contact groups and repeating events. An action on an account that isn't connected says "This account isn't connected" instead of going to another account, and a message whose From account is signed out stays in the composer (GHSA-4cgp-4pcq-4m7f)
- **Multi-account**: With several accounts signed in, a link or bookmark to a message has to name its account (links copied from Bulwark do); an older link opens nothing and says so. With one account signed in, old links open as before, also in the Pro interface
- **Offline**: A second mail server on the same host is a new owner on this device: what the device kept for the first one (offline mail, outbox, local drafts) is removed at the first sign-in to the second. The same happens when a server moves from http to https, to another port or to another path
- **Mail**: The sender logo and a trusted invitation show only for messages whose authentication results were written when they arrived. The message list shows an outside sender's logo once you have opened one of the sender's messages in the same account and it passed the sender check. Mail imported from a file is marked `$imported` and never shows a brand logo, a booking card or a verified invitation (GHSA-prh8-7whf-3x6r)
- **Booking cards**: A card names the domain that passed the mail server's sender check ("from shop.example") and marks buttons that lead to another site "Other site". It leaves out text that names another site or holds characters a card doesn't use, and shows only in the opened message and the conversation view. Checking a large mail for a forwarded booking no longer freezes the tab (GHSA-2c3h-qq57-gjfh)
- **Calendar**: The offer to remove a cancelled meeting appears only when the organizer sent the cancellation
- **Sender logos**: Sender logos and icons are served only to users signed in to this webmail, from its own pages; the mobile app gets brand logos through a small shared allowance. Logos are checked and drawn in a separate process with a deadline, and a logo whose styling holds anything but plain colours, strokes, fonts and transforms shows the site icon or initials instead. A crafted logo or mark certificate no longer stalls the server (GHSA-4p5p-7m2r-9jf2)
- **Attachments**: Preview, "Open in new tab" and WebDAV image thumbnails work only for types on a fixed list of images, audio, video, PDF and plain text; other files download. Every download is saved as a plain file and keeps its extension or gets the one of its type, and text attachments open with the right characters (GHSA-gv97-42f5-436q)
- **Plugins**: A marketplace install asks before it grants anything the listing didn't show: optional permissions, the hosts a plugin may contact, the app's routes it may post to, sites it may embed, servers its credentials go to, the privileged tier and a theme's skin. An update asks about what it adds, a rollback about what it brings back (and says when the directory had withdrawn that version), and both ask before they change which stored secret a plugin sends where. Uploading a ZIP asks nothing (GHSA-hj38-fjgj-f7hm)
- **Plugins**: A plugin that checks the links you open needs the new `links:check` permission, shown to the user and marked as needing care. `onToastShow` and `onToastDismiss` need `ui:notifications`. External Link Warning 2.0.0 keeps working when an admin installed it; installed by a user, it stops checking links until a release that declares `links:check`. A plugin's remote avatars load only from hosts it declared, and only when it may reach the network (GHSA-8w24-2h45-hr5f)
- **Plugins**: Stored plugin settings that aren't known to be plain stay sealed, a credential can use only a header from the list of credential headers, and a plugin installed under an id that held another plugin's settings starts without them. Settings kept from a removal before 1.15.0 no longer come back, and a setting of a kind other than text, secret, yes/no, number or choice reads as empty (GHSA-hj38-fjgj-f7hm, GHSA-8w24-2h45-hr5f)
- **Themes**: Theme, skin and print styles are checked as the browser reads them. `image()` and `src()` are removed, an unquoted address is taken out, and a sheet with an unterminated string, comment or block, or a print style with an escaped `<`, is refused whole. Installing a skin says what it does first (GHSA-8w24-2h45-hr5f)
- **App lock**: While the app lock is on, a push notification says only "New mail (account)", with no sender, subject or buttons, unless an unlocked Bulwark tab is open in this browser; where the service worker has no Web Locks it always does. Mail notifications and calendar reminders already on screen close when the app locks and when everyone signs out (GHSA-77fg-h3vg-rfr8)
- **Accounts**: Wiping one login from the device takes all of its notification state and keeps the app lock and do not disturb of the logins that stay. When everyone signs out, rescued drafts, the notification list and old file lists go too, and a calendar reminder's notification opens only a page of this site (GHSA-77fg-h3vg-rfr8)
- **Lite**: Lite served by Stalwart runs only the bundle's own scripts, and the static pages refuse to run inside another site's frame. Sign-in tokens are kept sealed in browser storage; where the key database is blocked or doesn't answer, a sign-in lasts as long as the page. A sign-in whose session lacks accounts or its API and download URLs is refused, the SSO return page leaves the history, a password sign-in is named as such in the account settings, and an export lists only the connector targets it can open (GHSA-94gv-pmv6-3wxm)
- **Admin**: The admin status check (the shield in the app) no longer sends a sign-in the mail server already refused, and counts its refusals with every other request. When several requests carry a sign-in the mail server no longer accepts, the webmail sends it once instead of once per request, so a page full of requests with a stale session can't get the webmail's address banned at the mail server (GHSA-gccm-j6rm-xjmf)
- **Organisation policy**: The policy stops checking app tokens after 20 refused ones per 15 minutes across all clients, and never checks a value that can't be a token. Past the limit, a token the webmail has seen work in the last hour still gets the full policy; any other token gets "try again later" (503), so the app keeps the policy it has instead of falling back to the public one (GHSA-gccm-j6rm-xjmf)
- **Admin**: Refused admin sign-ins no longer fill the audit log: an anonymous "Sign in as Stalwart admin" writes nothing, "too many attempts" is logged once per client, and signing out of the dashboard is logged only when a session was signed out. The Audit page also shows entries from the rotated log files
- **Server**: Without a shared store, rate limits are no longer forgotten when many new clients show up at once, and new devices are counted per account for the hourly limit on device registrations
- **Admin**: The dashboard can no longer remove the session secret the setup wizard stored
- **Impersonation**: "Return to my account" keeps a sign-in without "Remember me" a sign-in that ends with the browser, and a failed hand-off deletes the app password it may have created and no longer logs text from the mail server's answer
- **Plugins**: Plugin approval requests from users who sign in with an access token and a user name without a domain are filed under their full address
- **Plugins**: A plugin's dropdown list shows only while you are in its frame and the page was touched lately, starts with a row naming the plugin, and never covers the app's dialogs and menus, the rows that name a plugin, the subject, sender line, message details, warnings, notices and cards, the reader toolbar, other plugins' banners in the reader, or the top bars (GHSA-qg6w-wcr7-wf79)
- **Plugins**: A plugin's top banner stops at 120 px and its banners in the reader and above the message list at 400 px; taller content scrolls inside its frame. All top banners together take at most 30 % of the window; the first always shows, and the rest wait behind "More banners". Beside every top banner the app shows the plugin's name with a menu to turn it off (the name only for a plugin the admin turned on for everyone) (GHSA-qg6w-wcr7-wf79)
- **Plugins**: Every toast a plugin shows says "From the plugin <name>", its errors and warnings stay in the bell under that name, and a file a plugin opens in the preview says "Opened by the plugin <name>"
- **Plugins**: Plugin dialogs cut long titles, messages and fields to a size they can draw, the plugin sign-in return page shows only a known error code, a calendar plugin can set the meeting link only to an http or https link, and the remove dialog says that the plugin's settings and stored keys are deleted
- **Builds**: Image and release builds take `@sentry/cli` from the lockfile and run its step in a build stage of its own, and use base images pinned by digest. Every workflow action is pinned to a commit, release jobs start from a read-only token and build without a restored cache, Lite source maps upload from a job pull requests never start, and CI checks the `kind` download against its published checksum

### Changes

- **Sign-in**: The sign-in and session routes take only JSON bodies (`Content-Type: application/json`) and answer 415 otherwise. The app's own pages already send JSON; a script of your own that posts to these routes needs the header
- **Sign-in**: On instances with several sign-in servers or typed servers, a user whose sign-in stamp can't be read (a sign-in from before 1.19.0 not renewed since, or one sealed with an earlier session secret) and who signed in to a listed or typed server is signed out once at the next renewal. Users of the configured server keep renewing there. Without `SESSION_SECRET`, a sign-in to a typed server keeps no refresh token and lasts until its access token expires
- **Office**: Office editors that were open during the update keep saving until their access expires, six hours at most
- **Lite**: A tab still open from the previous version signs that account out once, at its next token renewal after the update, and the account's other tabs then ask for a sign-in at their next reload. Sign in again once
- **Move to**: In the unified inbox, Move to moves another account's message within that account and lists that account's folders under its address. Messages of several accounts can't be moved together with Move to; to move a message into another account, drag it onto that account's folder in the sidebar
- **Multi-account**: Switching accounts closes an open event or task editor and drops what was typed in it. Invitations and bookings in another account's mail are answered after switching to that account, and read receipts set to "Always send" go out automatically for the active account only
- **Impersonation**: Support staff who signed in with "Remember me" before this release come back from their next impersonation with a sign-in that ends with the browser, once
- **Install from source**: On Linux s390x, ppc64le or riscv64, run `npm ci` as `SENTRYCLI_SKIP_DOWNLOAD=1 npm ci`: the source map tool has no binary there. The Dockerfiles and setup.sh set it already

### Features

- **Mail**: "Group by date" in Settings > Message list, or in the ⋮ menu above the list, splits the list into Today, Yesterday, a weekday for the rest of the week, Last week, Last month and Older. Clicking a header folds its group, and j and k skip a folded group. Pinned threads sit under their own header above the dates. It is off by default and applies while the list is sorted by date
- **Attachments**: An attachment can be renamed in the composer before it is sent, and in the reader before you download it or save it to Files. The extension stays as it is
- **Tags**: Settings > Tags has a Custom color row under the swatches, so your own tags and a group account's shared tags can take any colour, from a colour code such as #1a73e8 or from the colour dialog
- **Sidebar**: Shared accounts can be put in any order by dragging them in the Shared section, or with Move up and Move down in an account's menu. The order is saved per login and syncs with your other settings. Until you change it, they stay alphabetical
- **Offline**: Settings > Offline has "Total size of kept attachments" for each account. The browser offers 1 GB and 2 GB, the desktop app also 5, 10 and 25 GB and No limit. The default stays 2 GB, and an admin's cap still applies (#1629, thanks @chodid)
- **Calendar**: Repeating tasks, such as ones made in CalDAV apps or on Stalwart, show and print on every day they are due in the month, week and day views. Checking one off completes only that occurrence, and opening one edits the series (#1621, thanks @sanitz)
- **Desktop**: "Always write messages in a new window" under Settings > App windows opens new messages, replies, forwards and drafts in a window of their own. Admins can preset or force it with the ComposeInNewWindow policy
- **Desktop**: "Open again after a restart" under Settings > Desktop app opens Bulwark again when you sign back in after a restart or sign-out, on the same folder, message or page
- **Admin**: Admins can pick the tags new users start with in the Defaults section of Admin > User policy, for everyone or per scope, or with `defaults.emailKeywords` in policy.json. An empty list gives new users no tags. Without a default, new users still get the seven colour tags, and accounts that already have tags keep them (#1612, thanks @DerFolder)
- **Admin**: "Additional admin accounts" under Admin > Authentication > Admin access names mail accounts, each on one of the configured mail servers, that get into the admin dashboard like a Stalwart superuser. They get the admin shield and, with Stalwart admin accounts set to Automatic, sign in without the admin password. They need no admin role in Stalwart
- **Admin**: The Recipient directory section in Admin > User policy can keep the accounts people see to the domains of their own addresses (Own domains only) and hide account names such as noreply (Hidden accounts). It covers the contacts directory, recipient suggestions, sharing, delegation, free/busy and plugin lookups. Stalwart itself still lists every account to a client that asks (#1635, thanks @dealerweb)
- **Plugins**: `search.clear()` ends a search the plugin started, and top-bar actions can show as pressed toggles (#1619, thanks @HOLOEYE-JZ)
- **Plugins**: `tasks.list` takes `calendarIds` to read only the calendars a plugin names instead of every calendar of every account (#1625, thanks @HOLOEYE-JZ)

### Fixes

- **Admin**: Auto-configure OAuth pre-fills the issuer URL from the Stalwart server's discovery document, registers Bulwark's login page as where SSO sign-out returns to, and says afterwards that everyone has to sign in again. When the admin sign-in needs an app password, it says to create one in Stalwart under /account > Credentials (#1611, thanks @tvaril)
- **Offline**: The Docker image leaves the language out of URLs, as documented, and the app's pages are kept for an offline start also when the server adds the language to the URL. Offline start works again in the browser and in the desktop app's Instance mode (#1626, thanks @chodid)
- **Desktop**: "Use my organisation's Bulwark instead" restarts the app on the step for the organisation's web address instead of the email address form (bulwarkmail/desktop#5, thanks @chodid)
- **Desktop**: On macOS, the folder sidebar's top row starts right after the traffic lights instead of leaving a wide gap and cutting the account name short
- **Desktop**: PDFs print from the file preview
- **Mail**: The blocked-content banner shows on messages whose body was already loaded, not only after opening them in a new window (#1639, thanks @SystemFuchs)
- **Mail**: With Reading width set to about 80 characters, the message sits in the middle of the reading pane instead of at its start edge (#1640, thanks @l4kr)
- **Security**: Masked addresses are hidden on Stalwart Community instead of saying "not allowed" (#1624, thanks @DerFolder), and a masked address can be created without a description (#1641, thanks @fred-bloggs)
- **Security**: The username for setting up mail apps shows the account address instead of %EMAILADDRESS% (#1633, thanks @caseyandgina)
- **Contacts**: The contact editor is locked while a save is pending, so changes made in the meantime are no longer lost when it closes (#1636, thanks @VasilisNtovolos)
- **Folders**: A folder the server refuses to delete stays in place and the failure is shown, instead of the folder disappearing with "Folder deleted" (#1634, thanks @VasilisNtovolos)
- **Setup**: `setup.sh` writes `.env.local` so the app reads every value as typed: a client secret with `$` or `#`, a company name with `#` and a theme colour no longer come out cut or changed. A second run reads the file it wrote instead of stopping right after the start, keeps the branding values, and leaves no `docker-compose.yml.bak` behind. A value with a single quote, a line break or a trailing backslash is refused with a message
- **Kubernetes**: The example generates the store password as hex, so it always fits in `REDIS_URL`; the store gets its password from a file instead of its command line
- **Admin**: The server log warns once a minute when no sender logo can be drawn because the drawing process doesn't start, and the admin shield shows at once after an admin signs in again, even if the mail server refused that sign-in shortly before
- **Compose**: A reply leaves out message ids with control characters or spaces when it threads to the original

## 1.21.1 (2026-11-11)

1.21.1 lists your masked addresses under Settings > Security on servers that offer them, adds a Tags menu to the composer and default values for template placeholders, and has a setting to open replies in the whole reading pane again. The focus outline is off by default now. Admins can return to their own account after impersonating a user, let an unticked sign-in last until the browser closes, and run Auto-configure OAuth on Stalwart 1.0.3 and later before any client exists. Times follow the 12- or 24-hour setting everywhere, tags with Cyrillic and other non-Latin names can be saved, and a calendar made for a shared account lands in that account.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous
- [@bultester](https://github.com/bultester)

**Monthly**

- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Changes

- **Accessibility**: The focus outline is off by default, since most people click into fields with the mouse and find a box round each one distracting. An outline you picked yourself stays, and so does the outline of anyone who turned on Always show focus. Windows contrast themes keep the outline unless you chose Off. To turn it on, pick a Focus outline under Settings > Accessibility or in the accessibility panel (Alt+Shift+A)

### Features

- **Security**: Settings > Security lists your masked addresses on servers that offer them, such as Stalwart Enterprise and Inbuxa. You can create one, copy it, give it a description, turn it off so new mail to it is rejected, or delete it for good (#1534, thanks @StefanSa)
- **Security**: The account security settings also work on Inbuxa servers (#1522, thanks @StefanSa)
- **Compose**: A Tags menu next to Options tags the message you write. Replies and forwards start with the original's tags, a group account offers the group's shared tags, drafts keep them and the sent copy carries them (#1610, thanks @tobiasge)
- **Compose**: "Replies under the message" in Settings > Composing > Replying is on by default. Turned off, a reply or forward takes the whole reading pane like a new message, as it did before 1.21. Admins can preset or lock it (#1606, thanks @dealerweb)
- **Templates**: A placeholder can carry a default, such as `{{checkin_time:15:00}}`. The fill dialog starts the field with it, selected, so typing replaces it and Tab keeps it (#1609, thanks @shadow1runner)
- **Mail**: "Show attachments in the list" under Settings > Message list turns off the attachment chips under each row. The paperclip and the verification code chip stay (#1604, thanks @tobiasge)
- **Accessibility**: Focus outline has an Off choice, in the settings, the accessibility panel and the admin defaults (#1603, thanks @dealerweb)
- **Calendar**: Task-only lists show below the calendars in the month, week and day views, with the same tick as in Tasks, and their tasks show on the grid (#1589, thanks @sanitz)
- **Calendar**: Task lists made in other CalDAV apps such as iOS, Thunderbird or DAVx5, and empty ones, are recognised as task lists (#1605, thanks @sanitz)
- **Sign-in**: With the Remember me box shown, admins can let a sign-in made with it unticked last until the browser closes instead of ending at the next reload, with "Keep unticked sign-ins until the browser closes" or `BROWSER_SESSION_SIGN_IN`. It needs `SESSION_SECRET` (#1559, thanks @ghozty)
- **Admin**: After impersonating a user, "Return to my account" in the notice at the top ends that session and signs you back in to your own account. Plugins with the `auth:impersonation-return` permission can draw that notice themselves and call `api.user.returnToOwnAccount` (#1538, thanks @fdisamuel)
- **Plugins**: `tasks.create` and `tasks.update` write a task's keywords, so a plugin can mark the tasks it makes (#1585, thanks @HOLOEYE-JZ)
- **Plugins**: In the desktop app, a plugin's own sign-in opens in an app window instead of the system browser, so it finishes inside the app, also under a base path (#1587, thanks @HOLOEYE-JZ)

### Fixes

- **Admin**: Auto-configure OAuth works on Stalwart 1.0.3 and later before any OAuth client exists. When the webmail session can't manage clients, it asks once for a Stalwart admin sign-in with a password, app password or API key, which goes only to the configured Stalwart server and isn't stored (#1611, thanks @tvaril)
- **Sign-in**: Stalwart scopes listed under Extra scopes reach providers such as Pocket ID that grant them per resource, so Account security shows app passwords and API keys again after a single sign-on (#1583, thanks @kavdau)
- **Pro**: Move, Delete, delete with mark as read, Undo and the archive key work on a message opened from a folder tab (#1575, #1584, thanks @VasilisNtovolos)
- **Folders**: A rename the server refuses keeps the old name and shows the server's reason instead of reporting success, a failed role change shows the server's folders again, and a refused new folder shows the server's own words (#1601, #1615, thanks @VasilisNtovolos)
- **Compose**: Recipient suggestions from an older lookup no longer replace newer ones or reopen the list after you picked an address (#1596, thanks @VasilisNtovolos)
- **Compose**: The Undo send toast stays readable when its button labels are long, as in Russian (#1599, thanks @Aclz), and the focus outline goes round the whole To field instead of over the address being typed
- **Times**: The 12- or 24-hour setting applies to the event and task editors, contact events, missed reminders, search previews, the outbox, mail transfers and settings lists, and contact birthdays and anniversaries follow the date order setting. Time fields read times typed as 1430 or 2:30 pm, also in full-width or Arabic-Indic digits (#1616, thanks @madsmh)
- **Tags**: Tags named in Cyrillic or other non-Latin letters can be saved, changing only a tag's colour or the case of its name keeps the tag on its mail, and a tag made in a group account's tag picker joins the group's shared tags (#1613, thanks @DerFolder)
- **Calendar**: A calendar made while managing a shared or group account in the settings is created in that account and listed under it, the settings group shared calendars by account, and a new calendar is offered only where the account allows one (#1617, thanks @chris-russell773)
- **Calendar**: A new calendar made for tasks is offered as a task list while it is still empty (#1595, thanks @madsmh), and the calendar of an account added second shows without a reload (#1618, thanks @SystemFuchs)
- **Calendar**: The event popup stays open while its More menu is open (#1598, thanks @tobiasge)
- **Calendar**: Invitations between two of the organisation's own domains on the same server no longer warn about missing authentication. The domains are the ones the External sender chip counts as internal (#1593, thanks @beja19)
- **Contacts**: Related contacts show by name instead of an id and open from the contact (#1578, thanks @spysz)
- **Mail**: Images a sender attaches a second time, as Exchange Online does, no longer show as attachments next to the picture they repeat, and the plain-text view lists the inline images it leaves out (#1614, thanks @dealerweb)
- **Mail**: The BIMI logo shows on mail between the organisation's own domains on the same server, and the verified check mark sits right after the sender's name
- **Mail**: Rows in the message list keep their measured height, so the row below no longer covers their chips
- **Avatars**: A person gets the same initials and colour in every avatar, and Han-character names show the given name, so 王阳明 shows 阳明 (#1581, thanks @ibayue)
- **Notifications**: The push notification prompts name the app in their title (#1577, thanks @alyyousuf7)
- **Settings**: The unified view settings show for a single account when the admin allows one of the views (#1594, thanks @StefanSa). The settings page no longer scrolls the window past the app, and Mountain View's settings search leaves out rows that layout doesn't show
- **Admin**: Admin pages keep their scroll position after saving or uploading
- **Desktop**: Questions in the Windows app's windows are no longer blank white cards (#1588, thanks @HOLOEYE-JZ), and the logo in the rail stays clear of the macOS window buttons
- **Plugins**: An inline slot's frame no longer shows scrollbars at fractional display scaling such as 125 % (#1602, thanks @HOLOEYE-JZ)

## 1.21.0 (2026-11-07)

1.21.0 can keep mail, calendars, contacts and files in an encrypted database on the device, so Bulwark opens at once and you can read, search, write and file mail with no connection. The new Bulwark desktop app for Windows, macOS and Linux is built on this release and is out as a [public beta](https://github.com/bulwarkmail/desktop/releases). The reading pane shows whole conversations, menus are the same everywhere, and files can be dropped onto any screen. Undo send is on by default, and an app lock with a PIN, a passkey or Windows Hello locks the app and the mail kept on the device. Admins can set the login page's background and layout, cap what devices keep offline and wipe a lost device. Push notifications open the right message and show sender and subject after the browser was closed. A first visit opens the sign-in page about 0.45 s sooner, and Greek and Norwegian Nynorsk are new languages.

### Desktop app beta

Download the beta from [github.com/bulwarkmail/desktop/releases](https://github.com/bulwarkmail/desktop/releases): an installer or MSI for Windows, a DMG for macOS, and an AppImage, deb or rpm for Linux, each for x64 and arm64. Windows builds are signed by Rath & Blume GbR, and macOS builds are signed and notarized.

- **Two ways to connect**: Straight to your own JMAP server, such as Stalwart, without running a Bulwark server, or to your organisation's Bulwark, which needs 1.21.0 or later for the desktop features
- **Sign-in**: You sign in through your browser, so your password manager, passkeys and your organisation's single sign-on work
- **Offline**: Mail is kept on the computer by default, so the app opens at once and works with no connection
- **Windows**: A tray icon with unread mail and the next event, notifications with Reply, Archive, Mark as read and Delete, plus Copy code on sign-in mail without opening the window, a taskbar badge and a jump list. Bulwark can be the default mail app for mail links and .eml, .ics and .vcf files, and adds "Send to > Bulwark". Files shows in File Explorer as "Bulwark Files" and downloads a file when you open it
- **Windows security**: Unlock with Windows Hello, sign in with Kerberos or NTLM to servers your organisation lists, and sign or decrypt S/MIME mail with certificates from the system store and smart cards
- **Windows and menus**: Messages and composers open in their own windows and come back after a restart. Quick compose opens from any app with Ctrl+Alt+Enter (Cmd+Opt+N on a Mac, Ctrl+Alt+N on Linux). Alt shows a menu bar, the keyboard shortcuts follow Outlook's, and the app has its own print preview and save dialog
- **Files and attachments**: Open an attachment in its usual program, edit it and put the saved version back on the draft, a reply or in Files. Sync any folder on the computer with a Files folder, and attach recently used files from the Attach menu
- **Import**: Bulwark finds Thunderbird profiles and Outlook PST files on the computer and imports the mail and address books you pick
- **Organisation**: Group Policy (ADMX), Intune, MSI switches, a macOS profile or `/etc/bulwark/policies.json` can set or force the server, plugins, offline mail, updates, the app lock and the Files options
- **Updates**: Installed with the Windows installer, on macOS or as an AppImage, the app updates itself and saves your drafts first. MSI, deb and rpm installs show when an update is out

This is a beta: new betas come out often, and some parts will change before 1.0. Please report what breaks at [github.com/bulwarkmail/desktop/issues](https://github.com/bulwarkmail/desktop/issues).

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- Anonymous
- [@bultester](https://github.com/bultester)

**Monthly**

- [@comexos](https://github.com/comexos)
- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Build**: Standalone builds and the Docker image no longer copy `.env` files or private folders from the build checkout, in any letter case and through links
- **Lite**: Signing in again to an account that is already signed in revokes the refresh token it replaces, instead of leaving the old grant open on the server (#1571, thanks @radialmonster)
- **Push**: A push preview renews only the login the push is for, refuses cross-site requests, and a sign-out can no longer be undone by a preview that was renewing its token (#1509, thanks @ASOwnerYT)

### Changes

- **Offline**: Offline mode moved to the new encrypted database. Your choice carries over and mail downloads again once
- **Mail**: Attachments always show right under the message header, after any security warning and before the remote-content notice and the text, on one row with "Show N more". The tiles are slimmer with the type on the preview and one download button, Save to Files and the other file actions show on hover, and Download all and Save all to folder sit together at the end of the summary line. The Attachment position setting is gone
- **Mail**: Compose sits at the top of the folder list on desktops, with one account switcher and one list menu. A half-screen window or 150 % zoom keeps the desktop layout; the phone layout starts below 600 px, and in a narrow window the sidebars open as drawers
- **Compose**: Undo send is on by default, with 5 seconds
- **Privacy**: Trusted senders are kept in their own address book by default, so the list is the same on every device. Senders saved on one device move into it once; servers without address books keep the list on the device
- **Settings**: Every setting sits on the page people look for it first, and links to the old places open the new page. The plain wording is the only wording in English, German and Vietnamese
- **Login page**: Without a background picture the sign-in page sits on the sidebar colour with a faint wash of the brand colour, the card looks like the app's dialogs, and fields and buttons have the app's usual sizes
- **Admin**: Plugins the admin installs are on for everyone, and users can turn them off unless they are forced. An update that adds a permission asks first. User features and settings sit with the organisation pages under Users and can apply to one domain or group

### Features

- **Offline**: Mail, calendars, tasks, contacts and files are kept in an encrypted database on the device, in the browser, the installed app and the desktop app. Bulwark opens from the local copy at once, and you can read, search, write, file, delete and answer invitations with no connection. Changes go out when the server is back, a send that lost its connection goes out once, and changes that clash with another device are listed for review
- **Offline**: Search kept mail with no connection, including word starts, exact phrases, words inside German compounds and both umlaut spellings. Online searches also show matches from kept mail, without duplicates
- **Offline**: Drafts and their attachments save on the device while offline and reach the server once. Attachments and inline images of kept mail stay readable within the sizes you choose, and the composer says when it is offline and keeps the message if Send can't go out
- **Offline**: Choose per account how far back mail is kept and how large attachments may be, see what it takes, clear an account, and follow the first sync with the time left. Bulwark says when the browser removed kept mail and downloads it again
- **Offline**: Export the mail kept on this device to mbox or an EML zip, also with no connection
- **App lock**: Lock the app and the mail on the device with a PIN, a passkey or Windows Hello after the time you choose, or in the desktop app only when the screen locks or at sign-out. PINs have at least 5 characters, and a policy can ask for longer ones or turn Windows Hello off (`AppLockHelloAllowed`)
- **Calendar**: Reminders come from the local copy, once across tabs and restarts and also offline. Reminders missed while the computer slept come as one summary, and recurring events remind on every occurrence
- **Notifications**: New mail notifications have Archive, Mark as read and Reply where the browser supports them, also with no tab open, and show sender and subject after the browser was closed when you signed in with "remember me"
- **Installed app**: Open .eml, .ics and .vcf files, share files and links into a new draft, open messages and drafts in their own windows, start a new message, Calendar or Contacts from the app icon's menu, and save all attachments to a folder
- **Organisation**: Admins can cap how many days, how large attachments and how much in total devices keep offline, forbid attachments, and wipe a lost device or all of a user's devices from the devices page
- **Organisation**: A refused login or an idle sign-out hides the account's mail on the device until the user signs in again, for at most 30 days, and the sign-in page says how many unsent messages wait. Organisations can ask for deletion at once instead
- **Mail**: The reading pane shows the whole conversation, older messages folded to a line and the newest open, with Reply, Reply all and Forward on each message. The list shows one row per conversation, and one message of a conversation prints from its own menu or with Ctrl+P
- **Mail**: Right-click and ⋮ menus are the same short menu everywhere, with key hints in your language and the rest under More actions. Move to lists folders in mail-client order with recent folders and a filter, and other accounts in named submenus. Right-click an address in a message to copy it, write to it, add it to contacts or find its mail
- **Mail**: Several selected messages can be starred, moved and marked at once, and one click selects every loaded conversation and offers the rest of the folder
- **Mail**: Drag files onto any screen to attach them, put pictures into the text, upload them to Files, or add .ics, .vcf and .eml files to the calendar, contacts or a folder
- **Mail**: The next message opens after Archive or Delete when the list is beside the reader, a click on a draft opens it in the composer, and Reply picks up a reply you already started
- **Mail**: Folded folders show their unread mail and float out the whole tree on hover, the search box suggests senders of the mail on screen, out of office can be turned off from the banner in the sidebar, and a forwarded message's header lists To and Cc
- **Mail**: The unified "All Trash" has a menu that empties the trash of every account (#1540, thanks @guisea)
- **Compose**: Undo send counts down. One question before sending lists everything that's missing, and a message can go out without text. Closing keeps the draft with "Draft saved · Open · Discard", a reply you didn't touch leaves no draft, and replies open under their message
- **Compose**: Full screen, Open in new window from a browser tab, Ctrl+K for a link, Ctrl+S to save and Ctrl+Shift+C or B for Cc and Bcc. The schedule dialog opens from Send's arrow, Insert link asks for the text and the address, and pictures dropped on the composer go into the text
- **Compose**: The formatting toolbar stays on one row with the rest under More formatting, the recipient picker lists your contacts with the directory on its own tab, and a message saves as a template with just a name
- **Calendar**: Tasks in task lists show and are on by default, and every signed-in account's calendars show together. Events keep their own time zone, picked by city. Drag across days in the month view to create an all-day event, and drag an event to move it by the distance dragged
- **Calendar**: Unanswered invitations are marked in the grid and can be answered there. Calendars can be renamed from their menu, Week view shows three days in a narrow window, a quick event without a title saves as "(No title)", and tasks have a right-click menu and Del with Undo
- **Contacts**: Import CSV from Outlook and Google with a column-matching step, merge duplicates with Undo, and act on all ticked contacts, Send email included. Saving no longer rewrites fields you didn't touch
- **Files**: A double-click opens the preview, files dropped on the Files screen upload straight away, and uploading a name that exists asks Replace, Keep both or Skip. Saved messages open from Files
- **Printing**: Printouts use the theme's print colours and the print styles add-ons offer
- **Settings**: Offline, Privacy and About have their own pages, and search finds everyday words. Layouts show a preview, Out of office starts with real text and can't go out blank, signatures use the composer's editor and can be edited per address on the Composing page, a new rule can also run on the Inbox's existing mail, and the server settings for other mail apps are listed
- **Settings**: An option keeps the account switcher at the top of the sidebar, on by default
- **Sign-in**: Bulwark asks for your email address first and finds your mail server. Gmail, Outlook.com and iCloud addresses get a plain explanation
- **Login page**: A language picker next to the theme button, and the Accessibility panel adds font, underline links, focus outline and large targets. The password field says when Caps Lock is on, and choices made here carry over after sign-in
- **Login page**: Admins set a background picture for light and dark mode, its dim and blur, and whether the form sits in a card or a side panel, under Admin > Branding, also per domain, or with `LOGIN_LAYOUT`, `LOGIN_BACKGROUND_LIGHT_URL`, `LOGIN_BACKGROUND_DARK_URL`, `LOGIN_BACKGROUND_DIM` and `LOGIN_BACKGROUND_BLUR`
- **Branding**: A `DOMAIN_BRANDING` entry can carry a colour palette for light and dark mode (#1549, thanks @ghozty)
- **Sign-in**: With `OAUTH_ONLY`, `OAUTH_PASSWORD_FALLBACK_ENABLED=true` keeps a "Sign in with a password" link on the SSO card, so SSO and password accounts work side by side (#1520, thanks @ibayue)
- **Settings**: `ACCOUNT_MANAGEMENT_URL` and `ACCOUNT_MANAGEMENT_LABEL` add a link to the mail server's account page under Settings > Account (#1570, thanks @radialmonster)
- **Admin**: policy.json can preset list settings such as the hover actions, and the log names defaults it skips (#1564, thanks @radialmonster)
- **Admin**: An admin's inline sidebar apps can download files, open dialogs and use the browser features listed for them, such as the clipboard, camera or microphone, and can have an image as their icon (#1544, #1545, thanks @HOLOEYE-JZ)
- **Admin**: A quick install from the marketplace shows the plugin's publisher and permissions first
- **Docker**: The image runs as any user id in group 0, for rootless and OpenShift-style deployments (#1569, thanks @mmomjian)
- **Plugins**: Calendar hooks `onCreatingEvent`, `onUpdatingEvent`, `onBeforeFetchEvents` and `onFetchingEvents` (#1504, thanks @paulhenry46)
- **Plugins**: Row badges can be icon-only and show row actions (#1512), and plugin search results take one line each with sender, date and score in a block whose height users can drag (#1565, #1566) (thanks @HOLOEYE-JZ)
- **Plugins**: Plugins can put buttons in the composer's top bar, set the subject of an open draft, get their own parameters from mailto: and new-message links, learn which draft was sent and put keywords on its Sent copy, and show a PDF or image in the file preview and print a PDF they made
- **Plugins**: In the desktop app, privileged plugins can sign and decrypt S/MIME with certificates from the system store (optional `keystore` permission)
- **i18n**: Greek (#1554, thanks @spapas) and Norwegian Nynorsk (#1560, thanks @gaupe75)

### Performance

- **Sign-in**: A first visit opens the sign-in page straight away, about 0.45 s sooner, without starting the mail view first
- **Startup**: The mail view's code loads while the sign-in form waits (not on Save-Data or 2G), the first mail requests go out sooner, the first list comes in one request, and the settings are asked for while the page starts. Chrome compiles the start-up scripts while they download, Bulwark Lite's included
- **Mail list**: Switching folders, searching and scrolling large folders redraws less, so search answers about 10-20 ms sooner
- **Reader**: Opening an HTML mail lays it out and sanitizes it once instead of twice
- **Composer**: Replies to large HTML mails open faster; the quote is no longer turned into text on every keystroke
- **Offline**: Searching kept mail answers about a third sooner and pages deep in a large folder open without slowing down, and opening the device's copy or checking for new mail no longer rewrites what didn't change

### Fixes

- **Push**: Tapping a notification opens the new message, however much older mail is unread; it opens the inbox only when the notification stands for several new messages
- **Push**: Signing out, removing an account and wiping a device end push notifications for that account, and "Email notifications" off and do not disturb keep push notifications off the screen, per account
- **Push**: Push comes back by itself when the browser replaces its subscription, with no tab open, and when the push service gave up on it. Turning push off and on again right away no longer ends in a time-out, and two tabs setting it up at once no longer get in each other's way
- **Push**: When two signed-in accounts could both be the one a push is for, you get a plain "New mail" instead of a preview from the wrong account. Notifications open in the app window, errors say what went wrong in your language, and an expired token no longer brings an audible "New mail" with no new mail (#1509, thanks @ASOwnerYT)
- **Push**: After the push connection comes back, changes missed in between are fetched (#1553, thanks @StefanSa), and a new push session no longer refetches everything
- **Accounts**: Losing the connection to the token server no longer signs you out or deletes kept mail. Stalwart's IP block or a gateway's 403 no longer cuts off an account, and an account the server refuses stops sending requests (#1539, thanks @Lenart12)
- **Sign-in**: On Stalwart 1.0.3, single sign-on and the password and TOTP sign-in ask for the scopes Settings > Security and the admin console need, and OAuth auto-setup gives the client full access (#1527, thanks @chodid; #1550, thanks @denclade). Auto-setup registers callbacks under the base path (#1551, thanks @VijayakumarRavi), and the RFC 8707 resource indicator goes on token and refresh requests too (#1524, thanks @Oktopus-IT-GmbH)
- **Admin**: The admin console button shows when any signed-in account is a Stalwart admin, also in Pro after a browser restart, and goes away when that account signs out (#1532, thanks @crowbait)
- **Admin**: The policy saves behind a proxy that changes the ETag when it compresses, such as Caddy's encode (#1557, thanks @Lenart12), and an admin theme keeps its skin after a reload (#1561, thanks @napolimaniax)
- **Admin**: Admin pages say when they couldn't load instead of an endless skeleton, audit entries show what changed and filter by plugin and theme actions, and the overview no longer offers an older version as an update
- **Admin**: The amd64 and arm64 images of one build carry the same build id, so mixed pods don't announce a new version (#1531, thanks @xnilsit), and the Docker build fits in Node's default heap (#1510, thanks @alyyousuf7)
- **Lite**: Lite on Stalwart picks up an edited policy.json and config.json on the next load (#1563, thanks @radialmonster)
- **Mail**: An .eml imported into Drafts is a draft you can edit and send (#1535, thanks @PoltoS), and the unverified sender notice names the original sender, not the SRS forwarder (#1542, thanks @guisea)
- **Mail**: Ticked messages are dropped when the search, the folder, a category tab or a filter chip changes, so Delete can't act on mail that is no longer listed. A folder no longer says it is empty while a filter chip or category tab hides its mail
- **Mail**: Security warnings show above the attachments, before any other notice, and settings changed just before a reload, a closed window or while offline are kept
- **Pro**: Reply and forward from a tab of another account use that account (#1511, thanks @AaronKokal). Archive works from folder tabs (#1572), reads that wait survive a refresh (#1568), rows stay unread when an automatic read fails (#1555, #1556), late list answers no longer replace newer ones (#1547), and tags keep to the room the row has (#1500) (thanks @VasilisNtovolos)
- **Pro**: Mail keys work in message and folder tabs and no longer act on the hidden mail tab, Calendar and Contacts tabs answer c, n and /, the list stays where it was when you come back, Ctrl+P prints only the tab in front, and tabs move or split wherever they are dropped, in right-to-left languages too
- **Composer**: A draft opened while another composer was open no longer gets that composer's text after a layout change (#1529), and abandoned send waits are cancelled (#1528) (thanks @VasilisNtovolos). Text typed while the Mountain View composer moves between window, card and pane is kept, and a recipient's closing bracket survives Backspace
- **Contacts**: A phone's custom type such as car shows in the editor and stays on save (#1515, thanks @rajil)
- **Calendar**: Calendar notifications page through and many come as one toast, and share toasts name the shared collection (#1567, #1552, thanks @HOLOEYE-JZ)
- **Files**: Office editing comes back after sign-in when the first status check was refused (#1518, thanks @MGTromp84)
- **Plugins**: Plugins load when the webmail is framed by an allowed portal (#1533, thanks @DodoLeDev). Escape closes only the plugin dialog, Enter no longer confirms a destructive plugin question while the focus is on Cancel, a plugin turned off during its first start stays off, and Tab skips plugin frames that show nothing
- **Welcome**: The welcome tips name only the apps that are turned on (#1562, thanks @rubypirate)
- **Phone and narrow windows**: About 150 layout fixes from 320 px phones to wide screens, at large text sizes and in right-to-left languages: the tab bar, drawers, reader and composer toolbars, Mountain View's search and compose window, month and week views, settings, filters, the marketplace and plugin dialogs no longer cut off, overlap or slide off the screen. Focus rings show on all four sides inside list rows, tabs, menus and the composer
- **Phone**: iOS picks the status bar style of the installed app (#1543), and search keeps to the safe areas (#1530) (thanks @8398a7)
- **Sidebar apps**: An inline app's frame stays hidden until it has loaded, so a dark theme doesn't flash white (#1526, thanks @oguzyilmaznet)
- **Look**: The Compose button has pill corners and a shorter Chinese label (#1548, thanks @ibayue), and Nynorsk country names are recognised in the address format (#1573, thanks @gaupe75)

## 1.20.0 (2026-11-03)

1.20.0 can keep recent mail on the device, so mail can be read, sorted and written without a connection and goes out once the server answers again. Mail comes in from mbox, Outlook PST, EML and ZIP files and goes out as mbox or ZIP, and proofreading plugins underline mistakes while you write. With the AI Assistant plugin 2.2 the assistant reads attachments and whole conversations, takes actions such as answering invitations or filing many messages at once, works with Files and sits next to every app. Admins can turn on phishing reports, classification labels, device policies such as no downloads or printing, announcements, company calendars and out-of-office templates. Bulwark can run as several instances that share one Valkey or Redis store, with Kubernetes manifests, Prometheus metrics, OpenTelemetry traces and error reporting. Every page shows its shape in your theme while the app loads instead of a blank screen, and attachments show as a bar of tiles under the message header. Vietnamese is a new language.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- [@bultester](https://github.com/bultester)
- Anonymous

**Monthly**

- [@Monarobase](https://github.com/Monarobase)
- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Changes

- **Mail**: Attachments show as a bar of equal tiles under the message header by default. The "beside the sender" position is gone and moves to the bar; "below the message" now shows larger preview cards after the body
- **Server**: Every response carries `X-Powered-By: bulwarkmail.org`
- **Admin**: The switch for user theme uploads, which users can't do, and the unused connector address setting are gone. Clearing the usage stats collector address now switches usage stats off

### Features

- **Offline mode**: Turn on "Keep mail on this device" under Settings > Backup & reset to read, flag, move and write recent mail without a connection. Mail is kept encrypted in the browser, up to the last 30 days of the Inbox and the folders you opened. The outbox sends in order once the server answers, never twice, and marks a message it can't confirm instead of sending it again. Nothing is queued while a plugin isn't running, and queued mail is held if the organisation's rules got stricter. Every sign-out deletes the offline data, and admins can forbid offline mode per domain or group. Not in Lite (#523, thanks @muelli)
- **Updates**: An open tab says when a new version was deployed and offers a reload, once however many builds go out, and never mixes files of two versions (#523)
- **Import and export**: Import mail from mbox (Thunderbird, Apple Mail, Google Takeout), Outlook .pst and .ost, .eml and ZIP files, keeping folders, dates and read and flagged state. Large imports pause at the server's upload limit and continue by themselves, and a stopped import continues where it left off. A folder or the whole account exports as mbox or as a ZIP of .eml files, streamed to disk so large mailboxes fit. Both are under Mail files in Settings > Backup & reset
- **AI assistant**: With the AI Assistant plugin 2.2 the assistant reads attachments, pictures and whole conversations, works on the messages ticked in the list, answers invitations, sets the out-of-office, creates filters, acts on many messages at once, changes settings when the admin allows it, works with Files, and sits next to Calendar, Contacts, Files and Settings too
- **Composer**: Proofreading. With a proofreading plugin such as Proofreading (LanguageTool), spelling, grammar and style mistakes are underlined while you write; click, tap or press Ctrl+' for up to five suggestions, and the toolbar lists all issues. Off until you turn it on under Settings > Composing; nothing is sent while a message is set to be signed or encrypted (#1397, thanks @Chaoskjell44)
- **Composer**: Switches for inserting the signature in new mail and in replies, forwards and quick replies. Both are on, so nothing changes until you turn one off (#1493, thanks @ibayue)
- **Composer**: Images in a template go out as inline parts, so Gmail and Outlook show them (#1492, thanks @shadow1runner)
- **Security**: Report phishing sends a suspicious message to the address the admin sets, as an attachment or an ARF report, with no copy in Sent, and moves it to Junk. Reported messages show a banner and their links are turned off (Organisation > Security)
- **Security**: Classification labels. Admins define labels, with presets for a generic scheme and German OFFEN / VS-NfD, a default, and whether a label is required. The composer has a label picker, and sent mail carries SIO-Label, Sensitivity and an optional admin header, plus a subject prefix that isn't doubled. Quick replies, plugin forwards, Pro tabs and Undo send keep the label, and received mail shows known labels (Organisation > Classification)
- **Organisation**: Device policies: no attachment or file downloads, no mail or folder export, no printing, no install prompt, push notifications without sender and subject, and a watermark with the user's address and the date. The push text and the office editor are enforced on the server (Organisation > Devices)
- **Organisation**: An announcement across the top of Mail, Calendar, Contacts, Files and Settings, per language, with a severity, a start and end time, and whether users can close it. Trash and Junk can say how long the server keeps mail there (Organisation > Notices)
- **Organisation**: An out-of-office template library. Users pick a reply and Bulwark fills in their name, the dates and a deputy (Organisation > Templates)
- **Organisation**: Admins can turn proofreading off, preset it or require it, for everyone, a domain or a group and per plugin, and preset or lock the writing language (Organisation > Proofreading, #1397)
- **Calendar**: "Suggest times" in the event editor finds the next slots that are free for every attendee whose calendar Bulwark can check, and lists who it couldn't check and why (#1164)
- **Calendar**: An invitation in a calendar shared with you can be answered as its owner; the organiser's reply names you with SENT-BY. Group mailbox calendars answer as the group (#634)
- **Calendar**: An out-of-office reply with dates puts a busy event in your calendar ("Block my calendar", on by default); admins can lock it. The start and end fields use the time zone set in Bulwark, not the browser's
- **Calendar**: Company calendars the admin lists show read-only under "Organisation" and can be hidden; their addresses stay on the server
- **Calendar**: Share your free/busy with a group in one click. Admins can share every user's free/busy with a group at sign-in
- **Calendar**: Timed events in the month view can show as a bar, coloured text or a dot and text (#1449, thanks @chodid)
- **Mail**: Shared mailboxes can be shown compact in the sidebar (#1483, thanks @HOLOEYE-JZ)
- **Mail**: Search in, under Settings > Message list, makes a new search look only in the open folder. Admins can preset or lock it (#1485, thanks @npXXX)
- **Mail**: Filter conditions can match a regular expression (#885, thanks @mbunkus)
- **Mail**: Replies come from the address a message was delivered to when To, Cc and Bcc match none of your identities (#1353, thanks @vanchaxy)
- **Mail**: The quoted history of iPhone Mail and Outlook replies folds behind the ••• toggle (#1476, thanks @mmomjian)
- **Mail**: On the phone in Mountain View, Reply and Reply all sit at the top of the open message (#1475, thanks @mmomjian)
- **Contacts**: The directory is hidden when the server refuses it, and users or admins can turn it off (#1457, thanks @SystemFuchs)
- **Loading**: From the first paint every page shows its own shape in the saved theme, density and layout: Mail's folders, list and reader, the calendar grid, Contacts, Files, Settings, plugin pages, the admin, sign-in and setup pages and the Pro workspace with its tabs. Linked messages, mailto links and connector links draw the page they open
- **Several instances**: Bulwark runs as several replicas behind any load balancer when `REDIS_URL` points them at one Redis-protocol store (Valkey, Redis, KeyDB, Dragonfly). Every replica sees the same admin config, policy, plugins, themes, branding, synced settings, plugin credentials, sign-in limits, pairing and hand-off codes, admin sessions and audit log, and an admin change reaches every replica within seconds. No replica needs a shared volume, and config can still come from read-only mounted files. Without `REDIS_URL` nothing changes (#1066, thanks @supu2)
- **Several instances**: An existing install moves onto the store by starting one instance with `REDIS_URL` on its old volume; `SHARED_STORE_EXPORT=1` writes everything back into the data folders. `/api/ready` answers 503 while an instance is starting or can't reach the store, and the admin Overview shows which storage is in use and how many instances checked in during the last minute (#1066)
- **Several instances**: One instance runs the telemetry heartbeat and the update check, and another takes over within about 40 seconds if it goes away. QR pairing and the browser sign-in hand-off work whichever instance the phone and desktop reach (#1066)
- **Kubernetes**: Reference manifests in `deploy/kubernetes` run three replicas with one Valkey store, with an overlay for config kept in git. CI deploys them to a kind cluster and checks shared sessions, config spread and zero failed requests during a rolling restart (#1066)
- **Monitoring**: Browser and server errors go to your own error tracker (Bugsink, GlitchTip, Sentry), set under System > Monitoring or with `ERROR_REPORTING_DSN`. Message text, addresses, URLs, file names and tokens are removed before anything is sent. Bulwark Lite reads it from `errorReporting` in policy.json
- **Monitoring**: Prometheus metrics at `/api/metrics`, on with `METRICS_TOKEN`: requests, sign-ins, calls to Stalwart and other services, browser errors, memory and event-loop lag. `/api/health/live` and `/api/health/ready` serve liveness and readiness probes, and the Docker image has a health check
- **Monitoring**: OpenTelemetry traces when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, with the trace context passed on to Stalwart
- **Usage stats**: A separate switch, off by default, also sends anonymous error counts, daily or within about a minute (`BULWARK_TELEMETRY_ERRORS`)
- **Logging**: Startup messages and admin audit entries go through the logger, so `LOG_FORMAT=json` covers them
- **Admin**: `OAUTH_RESOURCE` sends an RFC 8707 resource indicator with OAuth sign-ins (#1461, thanks @sorontoo)
- **Admin**: The marketplace shows a plugin's screenshots above its versions and opens them large on click
- **Mobile app**: The sign-in link hands the app a one-time code instead of the sign-in itself, and the app gets the organisation policy for its access token
- **Plugins**: Plugins can add a side panel beside the mail (#1496), open a dialog as a popover at the control that was clicked (#1497), draw the calendar's task view (#1498), and see task reminders and show reminders themselves (#1495) (thanks @HOLOEYE-JZ)
- **Plugins**: Tasks carry alerts (#1481) and links and related mail (#1482), `api.ui.openEmail` opens a message in the reader (#1466), star and after-send hooks name the mail's account (#1467), and input in a plugin frame counts as activity for the idle sign-out (#1456) (thanks @HOLOEYE-JZ)
- **Plugins**: The calendar API includes the contacts' birthday calendar with `contacts:read` (#1479, thanks @tobiasge)
- **Plugins**: `composer.getSnapshot` and `composer.readAttachment` read the draft with `compose:read`, and `replaceBody` takes an `expectedRevision` (#1443). Composer toolbar actions show in quick reply (#1445), and plugins can show progress toasts (#1442) (thanks @yontani)
- **Plugins**: Text checkers: `api.composer.registerChecker` with the new `compose:check` permission lets a plugin check what users write and have Bulwark draw its suggestions; a checker that only checks when asked needs `compose:read` (#1397)
- **Plugins**: Quick replies and plugin forwards go through send checks like the composer. Send-check plugins get what the user wrote without the quote, the recipients outside the organisation, each attachment's real file type and, with permission, its text. While a send check the admin forces on isn't running, Bulwark doesn't send and says why
- **Plugins**: Every link Bulwark opens, plain-text mail and middle clicks included, goes through link-check plugins with the address the browser really opens. With no third-party traffic, a plugin that only reaches servers an admin typed keeps running
- **Plugins**: Plugin frames can run work they can stop in a worker
- **Plugins**: A side panel next to Calendar, Contacts, Files and Settings (`app-side-panel`, permission `ui:side-panel`) that knows the open event, contact, selected files or settings page. Its button sits at the end of each view's toolbar, where Mail has it, and on phones a plugin dialog fills the space above the keyboard
- **Plugins**: `email.getAttachmentText` reads the text of PDF, Word, Excel, PowerPoint, OpenDocument, text, CSV, HTML, calendar and contact attachments, and `email.getAttachmentImage` hands over a picture made smaller in the app, without tracking pixels. `email.getThread` reads a conversation, the reader panel gets the messages ticked in the list, inline images carry their Content-ID and alt text, and `email.search` takes a `position`
- **Plugins**: `calendar.respond` answers an invitation the way the reader's banner does (new permission `calendar:respond`), `filters.list` and `filters.create` add rules the way Settings > Filters does, `email.batch` archives, moves, marks or tags up to 200 messages at once, and `app.setSettings` changes appearance, reading, composing, notification, calendar and accessibility settings through the settings pages (new permission `settings:change`). Settings the organisation set stay as they are, and each change comes with an undo
- **Plugins**: `api.files` finds, reads and attaches files, saves attachments to Files, creates text and Markdown files and folders, and moves and renames, in the user's own drive only. Replacing a file keeps the old version in the Files trash. There is no call to delete or share a file
- **Plugins**: `optionalPermissions` in a plugin's manifest lists permissions an older Bulwark doesn't know; Bulwark grants the ones it knows and installs the plugin without the rest. `api.host.features` says which of the new calls are there
- **Plugins**: Rules for every plugin: none can switch the out-of-office on while it forwards mail, or while Bulwark can't tell; plugin filters can't forward, redirect, reject or discard mail; a plugin's batch, archive or filter never files mail into a folder shared with others, and Bulwark refuses when it can't tell; plugin file writes stay in the user's own drive
- **i18n**: Vietnamese (#1448, thanks @vietnamvps)

### Fixes

- **Security**: A sender on the trusted list or in the trusted address book no longer loads remote content while the organisation blocks it, in settings, replies, reopened drafts and attachment previews included. Opening a reply or a draft no longer loads the quoted message's remote images
- **Security**: Plugins no longer receive their secret settings when the user is also signed in to the admin console
- **Mail**: Pictures Apple Mail sends inline show as attachments (#1478, thanks @JamesJosephFinn), and pasted images stay inside the message body for recipients and in Sent (#1451, thanks @neekonoff)
- **Mail**: Accounts with hundreds of folders load the folder list page by page and show the right hierarchy, also on Stalwart 1.0 (#1502, thanks @pirate)
- **Mail**: A notification from a shared mailbox opens that mailbox, Safari 16 included (#1499, thanks @Schrobo)
- **Mail**: With several accounts signed in, each shows its shared mailboxes, and the sidebar no longer redraws on every message open (#1486, thanks @npXXX)
- **Mail**: Recover deleted items lists messages on Stalwart 1.0 (#1480, thanks @spysz), and out of office is hidden when the account lacks the vacation permission (#1488, thanks @FSaurenbach)
- **Mail**: Printing a plain-text mail keeps its line breaks and quoted text, and plugins and plugin forwards get the text of an HTML-only mail instead of its markup
- **Mountain View**: Searching with a message open shows the results (#1468), the open folder isn't bold, so bold only means unread (#1469), the folders get their own heading under the unified mailbox (#1470), the unified inbox shows its real total (#1471), the select-all checkbox lines up with the rows (#1473) and a folder opens from anywhere in its row (#1501) (thanks @mmomjian)
- **Phone**: The mail body shrinks to its content when it gets shorter after opening (#1474), and the undo toast stays off the header (#1472) (thanks @mmomjian)
- **Composer**: Replies leave an empty line above the signature delimiter (#1503, thanks @Monarobase)
- **Composer**: Saving a rich text draft as a template keeps it as HTML and edits it in the rich editor (#1506, thanks @French-Asgeir), and plain-text templates and placeholder values keep angle brackets and ampersands
- **Composer**: Switching a reply to plain text keeps quote markers, list markers and image alt text, and switching back turns quoted lines into a quote again. Cloud attachment links and a plugin's template or signature change follow the draft's format, drafts reopened from the Pro view open in the format they were written in, and an HTML-only signature shows in the identity list
- **Composer**: Drafts wait for attachment uploads before saving and closing (#1454), discarding a draft cancels its pending uploads (#1489), and stalled uploads time out (#1464) (thanks @VasilisNtovolos)
- **Identities**: An identity can be saved without a display name (#1462, thanks @Enn0)
- **Out of office**: The plain-text part of an HTML reply stays in step after a reload, and saving an HTML reply no longer saves over and over
- **Calendar**: An HTML event description shows as text instead of markup, editing it saves plain text, and duplicating the event keeps its format
- **Calendar**: Picking a contact group as attendees adds its members (#1507, thanks @Schrobo)
- **Tasks**: A shared account without calendar access no longer breaks the task list (#1465, thanks @HOLOEYE-JZ)
- **Command palette**: The search field's focus outline stays inside the dialog (#1446, thanks @robertdoneill)
- **Filters**: Undoing the first filter rule works again; it left the rule's script active
- **Files**: Search results leave out the Files trash
- **Settings**: Two saves at the same moment, from two tabs or two instances, keep both sides' templates and calendar subscriptions. Settings or plugin credentials that no longer decrypt are moved aside as `.unreadable-<time>` instead of being overwritten (#1066)
- **Settings**: "Delete junk for good" syncs between devices, and the composing page shows the admin's locks for plain text and the reply identity
- **Accessibility**: Reset brings back the organisation's defaults and covers every option
- **Admin**: A mailbox can be opened through impersonation more than five times; expired support sessions' app passwords are cleaned up (#1436, thanks @shukiv)
- **Admin**: Every save refused by a read-only config answers with the read-only message instead of "Internal server error" (#1249, thanks @chodid), and with read-only config, `ADMIN_PASSWORD` and no admin.json the server starts instead of retrying to save the password forever (#1066)
- **Admin**: Saving the policy from a page opened before someone else saved says so and keeps your edits. After a password change the old password stops working at once, and a sign-out that couldn't be stored says so
- **Admin**: The log level and format set in the setup wizard or admin console apply, embedded mode posts to the parent origin set there, the setup wizard is skipped in demo mode without a mail server, and plugin credentials and update-check state survive a container recreate
- **Branding**: A re-uploaded logo or icon shows at once in the app, the app icons and link previews instead of after an hour or a restart. Logo and icon addresses now carry a version (`?v=`) in the stored config; going back below 1.20.0 needs the logos and icons uploaded again
- **Plugins**: Two settings of a plugin saved at once both stay, the plugin signing key is no longer replaced when two parts of the server create it at once, and approval requests and decisions reach every part of the server at once. Headers plugins add to an outgoing message are sent, and banner plugins are told when an admin opened the mailbox through impersonation
- **Plugins**: The composer's plugin panels have their buttons in the composer's header and no second header row, and the Files details panel's header is as tall as the other side panels. Stalwart 1.0 symlinks reach plugins as files, not folders, and saving an attachment to Files goes through the plugins that check uploads
- **Plugins**: A plugin's hidden frame no longer widens right-to-left pages, and the plugin proxy marks its "no third-party traffic" refusal as its own error, so plugins can tell it from a service answering 403
- **Marketplace**: An install is refused when the recorded directory keyring dates can't be read, instead of letting an older keyring through, and a plugin's permissions name the app and the plugin
- **Server**: The bare base path of a sub-path install redirects to the sign-in page (#1455, thanks @garceri), and with `HOSTNAME=127.0.0.1` behind a reverse proxy, redirects no longer send the browser to localhost over HTTPS (#1487, thanks @npXXX)
- **Lite**: Subscribe to calendar is hidden, since Lite can't fetch feeds

## 1.19.1 (2026-10-31)

1.19.1 shows a card above booking, shipping and order mail, with the times, tracking and status that matter, and can put a booking in the calendar and keep it up to date. Mail that passes DMARC shows the sender's BIMI logo as its icon. Archiving, moving and reporting spam from an open message now follow "Return to list", archiving in unread first opens the next unread message, and a shared mailbox sends through its own identity. Plugins can forward a message to an address the user allowed and print a page they made, and new mail plays the Involved sound by default.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Changes

- **Notifications**: New mail plays the Involved sound by default instead of the beep. If you never picked a sound you get Involved too; a sound you chose stays
- **Appearance**: List rows are no longer tinted with their first tag's colour by default. If you turned "Tint list rows by tag color" on yourself it stays on

### Features

- **Mail**: Booking, shipping and order mail that carries schema.org markup gets a card above the message: route and local times for flights, trains and buses, check-in and check-out for hotels, rental cars, events and restaurants, tracking for parcels and status for orders, with copy buttons and links that show where they lead. Flights, hotels and the other bookings can be added to a calendar you pick; a later mail about the same booking offers to update the event and a cancellation to remove it. Apple Wallet boarding passes and event tickets attached to a mail give the same cards. Cards appear only when the receiving server verified the sender's domain, never for forwarded mail, and everything is read in the browser without contacting airlines or carriers. Admins can turn them off under Policy
- **Mail**: Mail that passes DMARC for its From domain shows the sender's BIMI logo as the sender icon, with a check mark beside the name when a Verified Mark or Common Mark Certificate backs it. Bulwark checks the record and the certificate itself, since Stalwart doesn't do BIMI. A contact photo still comes first, and logos follow the sender icons setting and stay off when third-party traffic is turned off. Admins can limit logos to certificate-backed ones with "Require a mark certificate" or `BIMI_REQUIRE_CERTIFICATE`
- **Mail**: Expanded message headers in Mountain View have Reply all next to Reply (#1404, thanks @pcatapan)
- **Accessibility**: Each preset on the Accessibility page shows a small picture of what it changes
- **Admin**: On Stalwart 1.0, Auto-configure OAuth also registers a client for Bulwark Mobile, so the app signs in as a first-party client and gets the account security settings (#1459, thanks @Chaoskjell44)
- **Admin**: The marketplace shows the changelog of every version an update brings, not only the newest, and a rollback lists what it undoes
- **Plugins**: `api.email.forward` forwards a message with its attachments, from team mailboxes too, under the new `email:forward` permission. The user allows each address once, and can see and remove allowed addresses in Settings > Add-ons. A forward goes through the same checks and undo delay as a normal send
- **Plugins**: `api.ui.print` prints a page the plugin made, such as a readable invoice, without scripts or network access. The UI kit has a `Table` for line items and totals, and admin settings of type string can ask for a multi-line box with `multiline: true`

### Fixes

- **Mail**: Archiving, moving or reporting the open message as spam returns to the list when "Return to list after delete, archive, move or mark unread" is on, in Mountain View too (#1458, thanks @cmess0822)
- **Mail**: Archiving in unread first opens the next unread message instead of the first read one (#1453, thanks @ottsch)
- **Mail**: Search results can be moved into the folder that is open (#1452, thanks @sandrobraendli)
- **Mail**: A message sent from a shared mailbox uses that mailbox's identity for its From address, so the server no longer takes the envelope sender from one of your own identities (#1450, thanks @robinbohnen)
- **Mail**: Mountain View no longer offers Reply on drafts and scheduled messages in a conversation (#1404)
- **Mail**: Quick reply asks the same questions as the composer before sending: unfilled placeholders, a forgotten attachment and "Confirm before sending"
- **Mail**: The delivery report of a bounce or read receipt no longer shows as an attachment chip in the list or goes along when the message is forwarded
- **Mail**: The message list no longer jumps back while you scroll, the quick actions on the open message hide once the pointer leaves it, and a one-digit unread count stays next to the folder's total
- **Mail**: When two accounts have the same name, the account switcher shows the address as the title
- **Themes**: Unread mail stands out in Flat fields with a tint and a bar beside the avatar
- **Settings**: The density sample leaves out the preview line while "Show preview text" is off, and the search filter panel's button says Search instead of Done
- **Sidebar**: The gear and plus buttons in the header no longer run into the folder row below, and demo mode shows as a plain row instead of a tinted box
- **Accessibility**: With reduce motion, menus open in place instead of flashing in the corner first
- **Plugins**: Badges show on message rows drawn before the plugin started, and dev plugins whose dependencies only declare `main` or reach for Node built-ins now bundle
- **Server**: `npm start` listens on the `HOSTNAME` and `PORT` from `.env.local` (#1441, thanks @garceri)
- **Demo**: Replies sent in demo mode show in the conversation they answer, and the personal demo account has contact photos

## 1.19.0 (2026-10-29)

1.19.0 gives admins an Organisation area: signatures, disclaimers and template libraries per domain or group, external mail warnings, idle and session time limits, settings locked to a value, and one switch that stops all traffic to third-party services. On Stalwart 1.0, group mailboxes share tags and templates, a colleague can be made a delegate in one step, and mail deleted for good can be recovered from Stalwart's archive. A new Accessibility page in Settings has presets, text size and spacing, reading aids for mail and keyboard options, and the app was gone through with screen readers, the keyboard, contrast themes and large text. A usability pass made dialogs, menus, wording and phone layouts work the same way in Mail, Calendar, Contacts and Files, and added Undo for most mail actions, a Files trash and printing. Thai is a new language.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@systemflair](https://github.com/systemflair)
- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@Focus-On-Agency](https://github.com/Focus-On-Agency)
- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Changes

- **Accessibility**: Text size is now a share of the text size set in the browser, from 87.5% to 200%, instead of a fixed 14, 16 or 18 px, and small text everywhere follows it. The Animations switch is now Reduce motion, which follows the system unless you set it

### Features

- **Organisation**: The admin panel has an Organisation area where the user policy applies to everyone, a domain or a group. Admins can lock any setting to a chosen value or only preset it, accessibility options included, and export and import the whole policy as one file; an import names the locks and defaults it changes. Users see "Set by your organisation" next to a locked setting
- **Organisation**: Admins can set an organisation signature with placeholders for each user's name, address, company, job title, department and phone numbers, per domain or group, and lock it so it replaces everyone's own signature. Users fill in their details once under Settings > Account. Lines whose details are empty are left out (#908, thanks @chutescarabee7)
- **Organisation**: Admins can add a legal disclaimer that goes below every message when it is sent, never into drafts, and is shown read-only in the composer
- **Organisation**: Admins can give every user a library of templates, per domain or group, that users pick under "Organisation" in the template picker and can copy but not change
- **Templates**: On Stalwart 1.0, members of a group mailbox share team templates, and users' own templates are kept in their account so they follow them to every browser. Templates already in a browser move over on the first sign-in. Admins can lock team templates or leave users only the organisation and team templates
- **Tags**: On Stalwart 1.0, members of a group mailbox see the same tag names and colors on its mail, in the list, the tag picker, the sidebar and the unified inbox. They edit them under Settings > Folders & tags, where tags already on the group's mail can be given a name. Admins can lock the list per domain or group, for example so only team leads change it (#470, #1310, thanks @andrei-miron and @HOLOEYE-JZ)
- **Organisation**: Admins can label mail from outside the organisation with an "External" chip and have users confirm before sending to or inviting external recipients (composer, quick reply and meeting invitations), per domain or group. Partner domains and contacts count as internal. This replaces the External Mail Warning plugin, whose safe domains can be imported. Plugins can read `api.host.features.externalSenderLabel` and `externalRecipientWarning`
- **Organisation**: Admins can sign users out after a time without activity or a fixed time after sign-in, per domain or group. A countdown with "Stay signed in" comes first, open and minimised messages and quick replies are saved as drafts, and the login page says why
- **Delegates**: Settings > Sharing gives a colleague read, or read and write, access to all mail folders or just the Inbox, calendars and contacts in one step, lists who has access to what, and removes access everywhere at once. Admins can hide it per domain or group and limit every share dialog to read access on Organisation > Sharing
- **Recover deleted items**: On Stalwart Enterprise with archiving turned on, users bring back mail they deleted for good under Settings > Recover deleted items, or from a link in Trash when there is something to recover. Restored mail goes back to the Inbox unread. Admins can limit how many days back it lists or hide it per domain or group (#1319, thanks @svandive)
- **Privacy**: One switch, `NO_THIRD_PARTY_TRAFFIC` or Organisation > Security, stops every connection to services outside your own servers: telemetry, the version check, the built-in push relay, the official extension directory, sender icons, MyMemory translation, map links, OpenPGP key lookups and remote pictures in mail. Plugins that need network access don't run, and the page's CSP allows only the hosts you configured. Push registrations move to your own relay. The admin page lists what stays reachable (#903, thanks @rickgoud)
- **Team inbox**: The new official Team inbox plugin lets members of a team mailbox assign messages to each other, mark them done, and filter by "Assigned to me" and "Open"
- **Plugins**: Plugins can add keyword filters to the message list, shown as chips above it, put icons on row badges, show actions only in team mailboxes or for some keywords, change several keywords in one step, see the user's own account and which mailboxes are team mailboxes, and keep a small shared value in a team mailbox on Stalwart 1.0. Looking people up in the directory needs the new `directory:read` permission. Plugins can no longer set `$draft`, `$junk`, `$notjunk` or `$phishing`
- **Plugins**: `api.ui.openPage` moves the tab to one of the plugin's own pages (#1406, thanks @HOLOEYE-JZ). A plugin's search result snippet can mark what matched (#1418, thanks @HOLOEYE-JZ), and the results block holds its place while a plugin is still searching (#1419, thanks @HOLOEYE-JZ)
- **Accessibility**: Settings has an Accessibility page. Presets for screen readers, low vision, dyslexia, focus, keyboard and motor, motion and seizure safety, and deaf and hard of hearing users change several options at once and can be undone. Alt+Shift+A opens text size, contrast, motion and the presets from anywhere, and a button in the navigation bar can do the same
- **Accessibility**: Text can use Atkinson Hyperlegible Next, Lexend or OpenDyslexic, with more line, letter, word and paragraph spacing. More contrast works on any theme, and transparency can be reduced, links underlined, the focus outline made thicker and the pointer made larger
- **Accessibility**: Reading aids for mail: a reader view in the app's font, spacing and colours, read aloud with the browser's voice while highlighting what it reads, a reading mask that dims all but a band of lines, animated images paused behind a play button, HTML mail as plain text by default or per message, lines of about 80 characters, wide mail scaled down to the pane, HTML mail in the app's font and colours, and message bodies at the chosen text size
- **Accessibility**: Calendar, tag and folder colours can use a colour-blind-safe palette, and names can show next to colours: a tag's letter in its dot and the calendar's name on events
- **Accessibility**: Large targets make buttons, menu items, rows and switches 44 px. Simple mode shows one column and, if wanted, a paged message list. Submenus, previews and the rail peek can open only on click, and tags, filter rules, apps, accounts and Pro tabs can be reordered without dragging
- **Accessibility**: Single-key shortcuts can be turned off. Every app has landmarks, a page heading, skip links and F6 to move between panes, and ? opens the keyboard shortcuts of the app you are in
- **Accessibility**: Screen readers are told when a folder or search has loaded, how much new mail came, when a draft is saved and when the connection drops, and toasts are read out, errors assertively. Toasts stay while focused, Alt+Shift+N jumps to the newest, and the notification duration also covers undo toasts, errors and reminders. Visual alerts flash the tab title slowly, and plugin notifications stay off the desktop during do not disturb
- **Accessibility**: Plain language gives simpler English and German wording for sign-in, errors and Settings. Technical terms in Settings and the admin area get short explanations that work with keyboard, touch and screen readers
- **Accessibility**: Optional confirmations before deleting, archiving and sending, a prompt for alt text when an image goes into a message, an accessible example message in the template picker, and a default font and size for new messages
- **Admin**: Links to an accessibility statement, a barrier report, help, Easy Read and sign language show on the login page, in the settings sidebar and in the account menu when set with `ACCESSIBILITY_STATEMENT_URL`, `ACCESSIBILITY_FEEDBACK_URL`, `HELP_URL`, `EASY_READ_URL` and `SIGN_LANGUAGE_URL`
- **Admin**: `OAUTH_REVOKE_ON_SIGN_OUT=false` keeps the refresh token valid on sign-out, so Stalwart 1.0 keeps Bulwark in the user's connected applications and doesn't ask for consent again (#1388, thanks @Beckid)
- **Login**: `LOGIN_USERNAME_PLACEHOLDER` sets the placeholder of the login email field (#1423, thanks @DerFolder)
- **Login**: The SSO-only login page offers "Remember me", and the box decides for every single sign-on path (#1437, thanks @marketstead-dave)
- **Setup**: The setup wizard shows in the browser's language, in all 29 languages
- **Mail**: Ctrl+Z or z undoes the last mail actions, newest first, marking read or unread, stars and tags included. Delete to Trash, archive, move, spam report and remove from folder offer Undo in their toast, also after a move to another account and in lists that mix accounts
- **Mail**: Scheduled messages can be cancelled back into Drafts and rescheduled in the Schedule send dialog. "This morning" and "This afternoon" are offered as schedule times while they are still ahead (#1390, thanks @PoltoS)
- **Mail**: Before sending, Bulwark warns about unfilled placeholders such as [Your name], in every app language, and about unfinished text. The warning can be turned off
- **Mail**: Attachments can be saved to Files from the message, from shared and group mailboxes too
- **Mail**: The list header has a Sort menu and the folder's actions, and the filter panel is simpler, with on/off toggles, date and size ranges and every field in view
- **Mail**: A click anywhere beside a row's avatar or checkbox ticks it (#1381, thanks @mmomjian)
- **Mail**: A message whose sender check failed shows a warning shield instead of the sender icon
- **Composer**: Quoted reply history collapses behind an ellipsis (#1405, thanks @pcatapan)
- **Composer**: A recipient chip's menu moves it between To, Cc and Bcc, and the tag and template pickers can make a new tag or open the template manager
- **Command palette**: Mail's commands (reply, archive, delete, move, read state, spam, go to a folder), Calendar's, Contacts' and Files' commands, plugin pages, account switching and "search everything" are in the palette. Apps can add their own commands
- **Print**: Print or Ctrl+P prints a clean copy of the page instead of the app shell: the calendar's month, week, day, agenda, tasks and single events, and contact lists, contacts, groups and directory entries
- **Calendar**: Events can be searched from the toolbar, with / and from the command palette
- **Calendar**: Light event colours show events tinted with a colour bar, as in Outlook
- **Calendar**: A cancellation mail offers to remove the cancelled meeting from the calendar (#1425, thanks @chutescarabee7)
- **Calendar**: Dragging or resizing a repeating event asks which occurrences move, and the move can be undone. A single click on a month day or the all-day row opens the quick editor for an all-day event, and Shift+F10 opens an event's menu
- **Contacts**: Address books and contact categories can be deleted in Settings, and contacts move with Move to…
- **Files**: Deleted files go to a trash with Restore, Delete permanently and Empty trash. Files and folders move with Move to… and a folder picker, a folder downloads as a zip built in the browser with progress and cancel, and images and other files open in one preview with ←/→ to the next file
- **Files**: With a document editor configured, "New file" also creates Word, Excel, PowerPoint, OpenDocument and (where the editor edits PDFs) PDF files and opens them in the editor. It offers the formats the editor can edit; admins can narrow the list with `WOPI_NEW_FILE_FORMATS` and add their own blank templates, or other formats, with `WOPI_TEMPLATE_DIR` (#1393, thanks @Monarobase)
- **Files**: The Files settings sync with the other settings, with export, reset and a one-time move from this device
- **Phone**: Every app's phone header has notifications, the command palette and the account avatar, and Contacts gets a create button and long-press menus like Mail and Files
- **i18n**: Thai (#1379, thanks @phumiphat2201)

### Performance

- **Mail**: Shared accounts' folders load in batched, parallel requests instead of one request per account (#1409, thanks @truesysadmin)
- **Tags**: Tag counts come from one Keyword/get on servers that count keywords (#1399, thanks @lucamzanon), and a hidden tab recounts once it is shown instead of on every push (#1400, thanks @lucamzanon)
- **Push**: The keep-alive echo is skipped while the push stream is live (#1401, thanks @lucamzanon)

### Fixes

- **Accessibility**: Every form field, icon button and switch has a name screen readers read out, and password managers can fill the sign-in form. Dialogs, file previews, the document editor, the search palette and plugin dialogs keep the focus inside and give it back when they close
- **Accessibility**: The message list is one Tab stop that screen readers read row by row. The calendar grid and mini calendar work with arrow keys and read events with their date, the contact and files lists move with the keyboard, and menus, grid cells and other roving-focus controls show the focus outline
- **Accessibility**: Text contrast is at least 4.5:1 in every built-in theme, light and dark. Switches, selections and pressed buttons stay visible in Windows contrast themes, small controls have at least a 24 px target, and toasts move away from the focused control
- **Accessibility**: With a large browser text size the message list stays visible next to the reader and cut-off labels wrap, Aurora Glass turns solid when transparency is reduced, and animations inside mail stop with reduce motion
- **Dialogs**: Dialogs share one shell with the close button at the end, Escape, outside click and a discard prompt for typed changes, and their title stays in view while the content scrolls. The app's own dialogs replace browser prompts and confirm boxes, and leaving an editor or admin page with unsaved changes asks first, also on browser Back
- **Wording**: The same action has the same word, icon and place across Mail, Calendar, Contacts, Files and Settings, labels use sentence case, delete prompts say what is lost, and German addresses you formally everywhere
- **Mail**: A message has the same actions in its row menu, the reader's ⋮ and the phone panel. The selection bar has Archive, Report spam and a menu with the rest, the phone conversation view has Archive, Delete, Report spam, Mark as unread and Move, and a swipe archives or deletes a conversation row too
- **Mail**: Delete follows the Delete action setting, archiving a conversation leaves your sent copy in Sent, Undo after Report spam puts the message back, and View source shows the message's real source
- **Mail**: Clearing search filters keeps the open folder (#1430, thanks @creyD), system folder names are translated in advanced search (#1429, thanks @creyD), and a rule run on existing messages reads From, To and Cc conditions on Stalwart (#1424, thanks @creyD)
- **Mail**: A dmarc pass no longer comes with a warning about failed checks (#1403, thanks @Fneufneu), a DKIM pass reported only by `header.i` counts (#1420, thanks @DerFolder), and invitations from users on your own domains aren't flagged as unverified (#1374, thanks @chlw)
- **Mail**: Failed attachment downloads and partial or failed "Download all" say so (#1426, #1428, thanks @VasilisNtovolos), permanent bulk deletes that partly failed are reconciled (#1384, thanks @VasilisNtovolos), and the attachments of a previewed .eml preview too (#1395, thanks @lucamzanon)
- **Mail**: Conversations show the scheduled status (#1359, thanks @arnauda-gh), folder counts update as soon as a send removes its draft (#1412, thanks @NobinKhan), and a mail sent right after a proxy outage goes out from the account's identity (#1377, thanks @kisaanu)
- **Mail**: Attachment icons in the reader are coloured by file type like in the list, a mail's own overflow no longer adds a second scrollbar, and pushed notifications stay silent during do not disturb
- **Composer**: A send no longer races the autosave (#1394, thanks @lucamzanon), a draft written in another client keeps its paragraph spacing (#1416, thanks @b3rsrk), the footer drops its labels when the composer is narrow (#1375, thanks @rgaliull), and the install card stays off the Send button and remembers "Not now" (#1411, thanks @NobinKhan)
- **Sign-in**: The two-factor prompt shows as the next step instead of an error (#1422, thanks @DerFolder), password and two-factor settings show after a password and code sign-in (#1432, thanks @JamesJosephFinn), Lite on Stalwart no longer opens the browser's login dialog when the access token expired, uploads included (#1396, thanks @robinbohnen), and the account security docs open on bulwarkmail.org (#1387, thanks @DodoLeDev). Every app asks for a fresh two-factor code, not only Mail
- **Calendar**: Default alerts get account-wide unique ids (#1435, thanks @rich0), a shared calendar shows the colour the server gives it (#1414, thanks @chodid), and one account's tasks stay out of another's task list (#1380, thanks @HOLOEYE-JZ)
- **Calendar**: Week and day view fill with the visible hours and mark events that run past them, a saved event comes into view, short events open on click, and events you can't change offer no Edit, Delete, drag or resize
- **Contacts**: Exports are valid vCard 4.0 (#1407, thanks @motofix), escaped colons in imported vCard notes are decoded (#1438, thanks @tacky6775), and a new or duplicated contact shows after saving
- **Files**: Files list on Stalwart 1.0 when the account holds more nodes than one request returns (#1385, thanks @IchiganCS), and Back closes a preview or the document editor instead of leaving Files
- **Plugins**: Full-height app pages fill the page (#1357, thanks @yontani), and search stops waiting for plugin results when it fails
- **Right-to-left**: In Arabic, Hebrew and Persian, arrows, panels, drawers and the phone sidebar are mirrored, events sit on the right day, and senders, subjects and event titles keep their own text direction
- **Phone**: Tour steps open the screen they point at, toasts sit above the bottom bars and can be swiped away, and calendar, contact and settings rows put their actions behind a ⋮ menu
- **Build**: The production build's type check stays within 2 GB of memory (#1431, thanks @bagasme)
- **Demo**: Switching demo accounts no longer crashes, and forwarding as attachment, export, view source and file previews work in the demo

## 1.18.0 (2026-10-26)

1.18.0 works with Stalwart 1.0, released today, as well as with 0.16. Sign-in, calendars, contacts, files and sending were adapted to what changed in 1.0, and a Stalwart that was moved from 0.16 to 1.0 with Stalwart's migration tool keeps working with the same open tabs. It also fixes the findings of a security review of the whole webmail, more places where an action in a view that mixes accounts could hit another account's message with the same id, and a series of calendar bugs around repeating events. Plugins can show their own search results and a count on their buttons, quick reply can be turned off, and a new device offers to restore your saved account list.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Upgrading to Stalwart 1.0

- After moving Stalwart to 1.0, run **Auto-configure OAuth** once on the admin **Authentication** page. It registers Bulwark with Stalwart as a first-party client. Without it, mail, contacts, calendars and files work, but the account security settings (password, two-factor, app passwords) are not available, and single sign-on through Stalwart needs the registered client
- Stalwart 1.0 can't be installed over 0.16: its migration tool (`stalwart-migrate`) copies the data into a new store. Ids and sync state are kept, so Bulwark carries on without reloading anything, but OAuth tokens are not migrated: everyone who signed in with single sign-on, or with a password and a two-factor code, signs in again. Keep the server's public URL the same
- Admin sessions are signed out once by this update, and they now also end when you sign out or change the admin password

### Security

- **Plugins**: `/api/plugin-approval-status` refuses plugin packages while user plugins, plugin uploads or their review are turned off. Any signed-in user could fill the admin's review queue and the data directory with packages (GHSA-qc44-275p-gqw9, thanks @oguzyilmaznet)
- **Sidebar apps**: With `COOKIE_SECURE=true`, the unprefixed sidebar-app cookie is no longer trusted behind a TLS proxy that sends no `X-Forwarded-Proto`, so a sibling subdomain can't add origins to the page's `frame-src` (GHSA-cjm9-m826-mh78, thanks @oguzyilmaznet)
- **Sign-in**: A stored credential that the mail server refused (password changed, app password revoked) is not sent again for an hour, and a global cap stops a loop of them, so a stale session can't get the webmail's address banned by Stalwart for every user. Server-side calls forward the client address (GHSA-g6c7-r7wq-xrm2, thanks @oguzyilmaznet)
- **Multi-account**: More actions name both the login and the account. Removing a login whose folder was open, the Scheduled list, contacts in shared address books or another login, plugin moves, single-message archive and delete, the replied/forwarded flags, scheduled badges and Undo for a signed-out login could act on another account's message, contact or submission with the same id (GHSA-8x23-qw3w-mhrx)
- **Sign-in**: On a server that reports a bare login name, a token sign-in could claim that name on any domain and reach the synced settings and stored plugin credentials of that address
- **Sign-in**: A password and two-factor sign-in to a server you typed went to the default server when custom servers are allowed, and the password sign-in followed a mail server's redirect to another host with the password
- **Sign-in**: A password and two-factor sign-in without "Remember me" ends with the browser session instead of staying signed in for 30 days
- **Mail**: A link in a printed message can't redirect the webmail tab, links in conversation messages go through the same link check as the reader, a winmail.dat part whose type a browser would drop is downloaded instead of opened, and an unquoted `cid:` image no longer hides the rest of the message
- **Mail**: Outlook-style replies (plugin) no longer load the quoted message's remote images
- **Calendar**: Only a counter proposal from one of the meeting's participants can be applied to your meeting; anyone who knew its UID could propose a new time or place to all attendees
- **Admin**: `config.json`, the admin password hash and the setup token are written readable only by the app's user, a synced settings file can no longer pass as an admin session, and the setup wizard refuses a session secret under 32 characters
- **Server**: Request bodies over 10 MB are no longer buffered for every path before routing (only WebDAV uploads, the plugin proxy and office saves take more, and cap it themselves), answers from a mail server you picked are read up to a size limit, and the app files in the Docker image are read-only for the user it runs as
- **Dependencies**: undici 7.30.1 (GHSA-xjj6-f33q-929c)

### Features

- **Stalwart 1.0**: Calendars, tasks, contact photos, files, free/busy, sending past Stalwart 1.0's submission limit, phrase search, and its rules for keywords, file names and time zones work on 1.0 as on 0.16. Bulwark Lite installs as a Stalwart 1.0 Application
- **Plugins**: Plugins can show their own results in search and open the message a result names (#1336, #1338, thanks @HOLOEYE-JZ), and show a count on their buttons (#1345, thanks @HOLOEYE-JZ). `email.get`, `email.getRaw` and `email.getAttachment` take an optional account id, and summaries carry it
- **Accounts**: A new device offers to restore the saved account list (#1363, thanks @lucamzanon)
- **Mail**: Quick reply below messages can be turned off in Settings (#1370, thanks @maxhaomh)
- **Mountain View**: The inbox splits into Unread and Everything else, and attachment and code chips look like Gmail's
- **Server**: iCal subscriptions and other server-side fetches go through the outbound proxy when `NODE_USE_ENV_PROXY=1` is set. Bulwark still checks the address itself and asks the proxy for exactly that address (#1367, thanks @Jan0oo)

### Fixes

- **Sign-in**: Password and two-factor sign-in, Bulwark Lite and phone pairing work on Stalwart 1.0, single sign-on asks for mail, contacts, calendar and file access there, and a background account signed in with OAuth renews its own token instead of the active account's (#989, thanks @Almost-Senseless-Coder)
- **Sign-in**: Signing out of one login switches to the remaining one when it was signed in before the page loaded, instead of signing out of all, and an OAuth account that can't be restored has its refresh token cleared
- **Mail**: Bulk archive in the unified inbox creates each account's Archive, and a group account's year and month archive folders are reused
- **Mail**: The unified inbox shows new mail of a group or shared account and of another signed-in login without a click (#1350, thanks @ClapsAndJiggles), and message links open the message of the account they name (#1351, thanks @ClapsAndJiggles)
- **Mail**: The list keeps loading older mail when the server sent no total (#1364, thanks @inceblog), inline images whose part name is a path show (#1371, #1373, thanks @motofix), and Outlook-style HTML quotes without a border are kept (#1355, thanks @maxhaomh)
- **Mail**: Sent paragraphs keep the spacing the composer shows (#1340, thanks @arnauda-gh), replies to deeply nested quotes and mails full of blockquotes no longer freeze the page, and attachment names drop direction-override characters everywhere
- **Sending**: "Send now" of a group identity's delayed mail no longer drops it back into Drafts, own and group scheduled mail stay apart, a send refused for some recipients says so, and a held reply from a Pro compose tab still marks the original as answered
- **Calendar**: The open calendar updates and reminders fire on time when events change elsewhere (#1349, thanks @ClapsAndJiggles), events sit and resize at their clock time on DST change days (#1348, thanks @ClapsAndJiggles), a calendar added later follows the server's visibility (#1372, thanks @somus), a colour from the system colour dialog is applied (#1366, thanks @chodid), and hiding every calendar sticks
- **Calendar**: Editing, moving, splitting and answering repeating events keeps their changed and cancelled occurrences, organizer and answers, and asks attendees again only when the time changes
- **Calendar**: A subscribed feed's changes to events it still carries are applied, meeting replies are checked against the attendee who answers, exported events keep emoji and names with a colon, and the Calendar Agenda shows all-day events on their day west of the server
- **Contacts**: Photos, UIDs and group members are kept on Stalwart 1.0, and a closed directory says so instead of reporting a failed refresh
- **Files**: Folders and uploads work on Stalwart 1.0, symlinks show as links, shared folders sit under "Shared with me", and files copy between your drive and shared drives
- **Push**: Mail in an account shared into another signed-in login gets its notification again, previews work when the webmail reaches Stalwart on an internal address, and two logins with the same account id get a plain notification instead of the wrong preview
- **Lite**: A replayed deep link keeps its query parameters (#1352, thanks @ClapsAndJiggles)
- **Admin**: The allowed frame ancestors saved in the dashboard reach the header, and `setup.sh` asks again for a pasted session secret under 32 characters
- **Accessibility**: The rail's Mail entry is named "Mail" for screen readers, not its unread count
- **i18n**: Missing Estonian strings and the quick reply setting are translated, and the German account-list restore prompt addresses you formally

## 1.17.2 (2026-10-24)

1.17.2 fixes a cross-site scripting hole in re-opened drafts and keeps Safari from dropping push subscriptions after pushes that had nothing new to show. Drafts written as a group identity now stay in the group's Drafts, and bulk delete, trash and move with several accounts on different servers act on the right server. Plugins can update and remove their own tags, format dates in the user's regional settings and put buttons beside a sidebar section's title. User-facing texts use the configured app name instead of "Bulwark".

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- Anonymous
- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Composer**: The quoted original and the signature in a re-opened draft are sanitized before they render. A draft written by another client, or by another member of a shared mailbox, could carry markup that ran script in the webmail when you opened it (GHSA-g35q-3gpc-x2rr, thanks @muhammad-zeeshan1337)

### Features

- **Plugins**: Plugins can change the label, colour and visibility of the tags they added and remove them again with `keywords.update` and `keywords.remove`. Both need `settings:write` and never touch the user's own tags or another plugin's (#1333, thanks @HOLOEYE-JZ)
- **Plugins**: Plugin frames get the user's date locale, 12/24-hour setting, time zone and first day of the week, and can format with `api.i18n.formatDate` and `api.i18n.formatTime`, without asking for `settings:read` (#1335, thanks @tobiasge)
- **Plugins**: A new `sidebar-section-actions` slot puts a plugin's buttons beside its sidebar section's title instead of in a row below it (#1317, thanks @LeonardNJU)
- **Admin**: A policy switch lists the Tags above the shared mailboxes in the sidebar, so they stay in sight when many shared mailboxes are expanded. It is off by default (#1334, thanks @HOLOEYE-JZ)
- **Branding**: Default apps in Settings, the "Open Bulwark" notification, the rate-limit banner, the plugin connect dialog and the connector page use the configured `APP_NAME`, and the settings search finds them by it (#1314, thanks @ghozty)

### Fixes

- **Push**: Every push ends with a notification, also one that brings nothing new (a redelivery, mail already read or already announced), and a slow preview gives way to the generic notification after 10 seconds. Safari treats a push without a notification as silent and drops the subscription after three (#1322, thanks @oguzyilmaznet)
- **Mail**: A draft written as a group identity is saved in the group account's Drafts, where its Sent copy also goes, instead of in your own (#1090, thanks @hildebrandttk)
- **Mail**: A sub-address of your own address (you+tag@) sends from your account, even when a shared catch-all account has a wildcard identity for the domain
- **Mail**: Bulk delete, trash and move send each message through the login that owns it. With accounts on two servers that use the same account id, they went through the first login and could hit an unselected message on the other server (#1307, #1326, thanks @VasilisNtovolos)
- **Mail**: Dragging several messages out as a ZIP fails with a message when one of them can't be fetched, instead of leaving it out, and the same selection can be tried again (#1306, thanks @VasilisNtovolos)
- **Tasks**: A task alert relative to the start fires from the task's start instead of its due date. A task without a start still counts from its due date (#1328, thanks @ClapsAndJiggles)
- **Plugins**: Plugins installed by the admin are listed in browsers that can't cache their code, such as some private windows (#1327, thanks @ovizii)
- **i18n**: The Ukrainian "Forward" and "Move to" are translated as the actions, not as "ahead" and "go to" (#1311, thanks @vladonv)

## 1.17.1 (2026-10-22)

### Security

- **Dependencies**: Next.js 16.4.2 and DOMPurify 3.4.17 fix six published advisories, three of them critical. None of them reached Bulwark: the webmail has no `use cache` functions and no Server Actions, its image optimizer refuses SVG and runs on sharp 0.35.5, which already carries the fix, and the mail sanitizer uses none of the DOMPurify modes the bypasses need (SAFE_FOR_TEMPLATES, IN_PLACE, XHTML parsing). Updating is still recommended

1.17.1 stops the background-notifications prompt from asking you to turn push on while the app is still restoring a subscription the browser dropped, and an open tab now repairs a dropped subscription on its own. The message list stays within the screen on phones, and a browser that was already signed in hands a mobile sign-in to the app again.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Changes

- **Dependencies**: vitest 4.1.12 and vite 8.3.5 (npm audit)

### Fixes

- **Push**: The background-notifications prompt waits for the background re-sync and only asks if push is still off afterwards, instead of appearing while the app is restoring a subscription Safari dropped (#1321, thanks @oguzyilmaznet)
- **Push**: A tab that stays open notices when the browser drops or replaces its push subscription and registers the new one at once, and coming back to the tab recreates a lost subscription instead of waiting for the next reload (#1321)
- **Mobile**: On phones, the message list is never wider than the screen, so the header's buttons, each row's date and the subject's ellipsis stay on screen and the selection toolbar compacts its buttons
- **Login**: A mobile sign-in opened in a browser that was already signed in keeps the sign-in form and hands the sign-in to the app, instead of opening the mailbox and leaving the app stuck in its sign-in sheet

## 1.17.0 (2026-10-21)

1.17.0 gives plugins real panels: a panel next to the message you write or read can fill its height, start folded, be opened by the plugin, and be dragged wider, and plugins get right-click menus on selected text in the composer and in a message. Plugins can also search mail and the settings, read the user's preferences and the app's version. The AI Writing Assistant in the marketplace builds on this and needs this release. The reader's side panel stays open from message to message, and the admin panel is reworked around a settings-style sidebar with one URL per page. The Docker images move to Node.js 24.22.1 for a Node.js security fix.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Server**: The Docker images are built on Node.js 24.22.1, which fixes an out-of-bounds write in the Brotli decoder (CVE-2026-111497). The server decodes Brotli responses when it fetches a calendar subscription, a WebDAV share or a plugin request, so a signed-in user could point it at a host that sends a crafted response and run code on the server. The same Node.js release fixes TLS hostname checks for servers addressed by IP. Standalone installs run on the system's Node.js: update it to 22.23.4, 24.22.1 or 26.12.1

### Features

- **Plugins**: A panel slot (`composer-sidebar`, `composer-sidebar-right`, `email-detail-sidebar`) can fill its panel and scroll inside (`fill`), start folded until the user or the plugin opens it (`startFolded`), and be opened, closed and toggled by the plugin with `api.ui.openPanel`, `closePanel` and `togglePanel`, which answer null where no panel is on screen (phones), so a plugin can fall back to a dialog. A panel opened this way gets a `focusRequest` prop
- **Plugins**: The composer's plugin panels get the composer id, the draft and the selected text as it changes; the reader's side panel gets the selected text; reader frames learn whether they are on a phone, a tablet or a desktop (`deviceType`)
- **Plugins**: Right-click menus on selected text: `composer-selection-menu` in the message being written and `reader-selection-menu` in an open message. The browser's own menu stays until a plugin adds entries; the webmail then draws Cut and Copy and the plugin's entries, and the click carries the selected text
- **Plugins**: Text selected inside a message's body (an HTML mail in its frame) now reaches `onTextSelectionChange`
- **Plugins**: Plugins can search mail with `api.email.search`, search the settings and read the user's preferences, and read the app's name and version with `api.app.getInfo`
- **Mail**: The reader's side panel stays open when you move to another message, and its toggle sits in the reader toolbar, which now runs over the side panels to the right edge
- **Composer**: The plugin panels beside the composer can be dragged wider or narrower, and keep their width
- **Admin**: The admin panel is reworked around a settings-style sidebar with one URL per page, the real navigation rail and extension icons

### Fixes

- **Mail**: Rescheduling a scheduled message cancels the original send before creating the new one, so it works on servers that allow one active submission per message (#1308)
- **Mail**: Dragging messages out of the list and downloading attachments, inline images and the raw message in the Pro view use the account that owns the message, so shared and secondary-account messages no longer fail (#1299, #1300, thanks @VasilisNtovolos)
- **Mail**: Deleting a message from its hover actions shows the actions on the next row that slides under the pointer, so you can delete one after another from the same spot (#1297, thanks @dealerweb)
- **Mail**: PDF attachment previews open in Safari (#1301)
- **Mail**: The contact card for a sender or recipient opens in place instead of sliding in from the top left
- **Plugins**: A plugin's passphrase dialog stays open while you type (#1302)
- **Plugins**: The push preference mirror no longer throws in sandboxed plugin frames (#1298, thanks @dealerweb)
- **Layout**: A pane divider stops following the mouse when the button is released over a frame
- **i18n**: The German dialog that hands a sign-in to the mobile app is translated (#1296, thanks @dealerweb)

## 1.16.0 (2026-10-19)

1.16.0 regroups the settings into fewer pages with an Advanced switch for the power-user options, shows the message list as columns on request, turns @mentions into contact chips, and opens the company directory in contacts and the composer. The marketplace can install any version of an extension and roll back to a replaced one, admins get policies for the colour mode, archiving and the provider sign-out, and the Estonian locale arrives. A security audit of the whole app fixed cross-account actions on repeated message ids and about thirty smaller findings.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@bultester](https://github.com/bultester)
- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@superspacehosting](https://github.com/superspacehosting)
- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Mail**: Delete, move and drag in merged views and cross-account search act on the clicked message. When two accounts had messages with the same id, the action could hit the other account's message, which also made sent mail vanish from the Sent folder (#857, GHSA-8x23-qw3w-mhrx, thanks @FeliceBalsamo and @knittingcode)
- **Mail**: HTML attachments preview as sanitised text in a locked frame. The preview used to open the sender's HTML as a same-origin document that could run script in the webmail origin
- **Mail**: A crafted style attribute, read-receipt header, mail body or subject no longer freezes the reader or the message list
- **Mail**: Only an SPF or DKIM pass aligned with the From domain counts as sender verification, and oversized winmail.dat and embedded message parts stay attachments instead of being decoded on open
- **Mail**: Attachment names show without directional override characters, and imported and synced HTML templates are sanitised before the composer previews them
- **Login**: The login page asks before handing a sign-in to the mobile app, and only hands it to the app's own callback link
- **Login**: Failed sign-ins are capped per client at 5 in 15 minutes, and the client address is forwarded to the mail server as X-Forwarded-For so the server's own limits hit the client instead of the webmail. Add the webmail to Stalwart's server.proxy.trusted-networks for that to take effect
- **Login**: Synced settings are keyed on the account a token login resolves to, not on the claimed name, so two users can no longer share a settings blob
- **Admin**: OAuth client secrets and the session secret stay out of the admin audit log, the config API and dashboard writes
- **Admin**: OAuth discovery no longer follows a redirect to another host, the extension directory URL cannot point at a private address, a directory keyring older than the newest one seen is refused, marketplace versions are validated and a silent downgrade on update is refused, and the installer writes its env file readable by its owner only
- **Plugins**: Plugin POSTs stay off the plugin proxy, secrets, agenda, ical and translate routes, only a plugin known to the server can connect and use credentials, plugin-authored HTML drops remote images, and a plugin frame that navigated to another document gets no more host messages
- **Server**: TLS responses carry HSTS and the X-Powered-By header is gone. Upstream mail server requests get a deadline, CalDAV discovery probes and concurrent favicon fetches are bounded, and calendar feeds, synced settings blobs and the settings route have size caps

### Features

- **Settings**: The settings are regrouped into Account, Security, Notifications, General and Appearance, the mail pages Message list, Reading, Composing, Folders & tags, Filters and Out of office, then Calendar, Contacts, Files and Add-ons with the plugin pages under it, and Backup & reset. Every page has a jump row to its sections, settings links can name a section, and old settings links keep working
- **Settings**: An Advanced switch hides power-user settings until turned on. Search results and section links that point at a hidden setting turn it on
- **Settings**: Themes show as one row with a Show all button, and the settings search box looks like the mail search box
- **UI**: The message list can show as columns with one-line conversation rows (#262, thanks @fdisamuel)
- **Composer**: Typing @ offers contacts and adds the picked one as a recipient. Mentions become chips with a contact card on hover, in the composer and in received mail
- **Contacts**: The company directory can be browsed in contacts and the composer (#1253, thanks @diegonix)
- **Mail**: "Remove from this folder" takes a message out of just the open folder when it is in several (#615, thanks @arnauda-gh)
- **Mail**: n jumps to the next unread message (#514, thanks @muelli)
- **Mail**: Shift+arrow keys extend the selection (#992, thanks @IntExCZ), and while selecting, a click anywhere on a row ticks it (#1014, thanks @mmomjian)
- **Mail**: Search results from all folders show the folder (#1172, thanks @PoltoS)
- **Mail**: Your own folders are listed in a separate section of the sidebar (#1205, thanks @roedy-dev)
- **Mail**: The counter can be set per folder, e.g. keep the Drafts count with totals off (#982, thanks @mbjboon-netizen)
- **Mail**: The account dot in the unified view can be hidden (#912, thanks @mmomjian)
- **Mail**: Sender icons are refreshed when they changed on the sender's website (#960, thanks @IntExCZ)
- **Composer**: Message priority can be set in the composer (#970, thanks @douwezijlstra-frl)
- **Composer**: Templates get numeric date, day, month and year placeholders (#1284, thanks @Yahatix)
- **Accounts**: When the admin turns on "Account List Backup: Passwords", saving the account list offers to include the passwords of accounts signed in with a plain password, encrypted in the browser. Restoring signs those accounts in in the background (#1247, thanks @lucamzanon)
- **Admin**: The theme policy can set and lock the colour mode (#1280, thanks @chodid)
- **Admin**: A configured logout URL ends the provider session for providers whose discovery has no end_session_endpoint (#1279, thanks @chodid)
- **Admin**: A policy gate turns archiving off (#1257, #1258, thanks @HOLOEYE-JZ)
- **Admin**: The admin panel asks before leaving with unsaved changes (#1255, thanks @passibe15)
- **Admin**: The version is hidden from the connector probe when the login page hides it (#896, thanks @x86dev)
- **Marketplace**: Any version of an extension can be installed. The detail page lists every version, previews the picked one and warns about withdrawn versions, advisories, deprecations and suspensions, the listing can be sorted and filtered to installed extensions with an updates strip, and an install link can name the version to offer
- **Marketplace**: Replaced plugin and theme versions are kept and can be rolled back to
- **Plugins**: The UI kit gets a Combobox (#1251, thanks @tobiasge)
- **Translations**: Estonian is a new locale, including the company directory and the strings added since (#1254, thanks @raudraido)
- **Demo**: The demo follows one persona with a work account, a personal account and a shared Support mailbox, with real headers, an invitation, mentions, tags, templates and files

### Changes

- **Marketplace**: The marketplace talks to the extension directory's v2 API only. A self-hosted directory older than 2026-10-14 no longer works with it
- **Plugins**: A user credential now exists only for a registry plugin or an admin-approved upload whose manifest declares it. Approvals made before this version need a fresh approval request before the plugin can use credentials
- **UI**: The whole app uses the theme's sans font (#1278, thanks @chodid)
- **UI**: The app switcher uses simpler calendar, contacts and files icons, and the calendar, contacts, files and settings sidebar headers have the mail header's height
- **Performance**: Starting a search no longer re-renders every row

### Fixes

- **Mail**: Push notifications can be enabled for an account with access to a shared folder (#1050, thanks @magnetic6)
- **Mail**: The list shows the mail's own date and keeps it on .eml import (#891, thanks @johnnyq)
- **Mail**: PGP and S/MIME messages inside conversations are decrypted (#902, thanks @rajil)
- **Mail**: Attachments preview in the installed app instead of opening a blank window (#865, thanks @navidrast)
- **Mail**: Message previews drop plain-text emphasis markers (#1260, thanks @mmomjian)
- **Mail**: Today's and yesterday's mail are told apart by the time zone setting in the list and the sender line (#1259, #1262, thanks @mmomjian and @balabommablock-cpu)
- **Mail**: The category tab filter is kept when the mailbox refreshes, and the whole folder comes back after a restart when a category tab was open (#1264, #1265, thanks @alyyousuf7)
- **Mail**: Shared folders from other servers are kept when they reuse an account id, and a shared folder reachable through two logins is listed once in cross views (#1108, thanks @hildebrandttk)
- **Mail**: Renaming a tag follows it into the filter rules that name it, and keeps vacation forwarding and plugin vetoes while doing so (#854, thanks @dev-hive-kazniisa)
- **Mail**: Bulk archive across accounts is routed by the owning account, and Archive is only created where the account allows it (#1178, thanks @VasilisNtovolos)
- **Mail**: Conversation blobs are fetched from the message they belong to, and file previews stay open in development Strict Mode (#1287, #1288, thanks @VasilisNtovolos)
- **Mail**: A shared conversation is marked read on the owner account, and the mark-as-read delay is followed when expanding a conversation or opening a Pro folder row (#1272, thanks @Peterka35)
- **Mail**: The reader's Move, Tag and Rules flyouts open on the side with room (#1261, thanks @beja19)
- **Mail**: Vacation filter rules are skipped on shared accounts without Sieve (#1263, thanks @somus)
- **Mail**: Nextcloud filter markers inside rule text are ignored
- **Composer**: A reply to a message from another connected account is sent from that account to the right recipient (#703, #1270, thanks @jesperordrup and @vixh)
- **Composer**: Replies whose From is picked after the composer opens are signed (#842, thanks @mmomjian)
- **Composer**: A contact group whose member is not an address is no longer sent (#795, thanks @brambuijs)
- **Composer**: Your own address stays out of reply-all before your identities have loaded (#803, thanks @lucletoffe)
- **Composer**: Sent mail keeps blank lines instead of collapsing them (#1015, thanks @mbjboon-netizen)
- **Composer**: Inline images in replies and forwards are attached once (#1125, thanks @guisea)
- **Composer**: The quote containment styles stay in the editor and out of the sent mail, and a quoted original can no longer paint over the composer
- **Composer**: The composer opens when the mail client can't report directory support
- **Composer**: A click on a mention chip opens the contact card instead of the mailto handler in Firefox
- **Calendar**: Zero-length events end at their start instead of midnight (#837, thanks @Flying-Bas)
- **Calendar**: Invitation times show in your time zone (#1252, thanks @TomekCodeWave)
- **Calendar**: Answering an invite sent to a non-primary identity works (#1283, thanks @taranasus)
- **Calendar**: The visible range is refetched after creating a recurring event (#1268, thanks @sanitz)
- **Calendar**: Month view day columns align with the header (#1286, thanks @tobiasge)
- **Tasks**: An all-day task's due and start are sent as a LocalDateTime (#1256, thanks @sanitz)
- **Notifications**: Push notifications stay silent when the notification sound is off (#1289, thanks @chreds)
- **Admin**: The admin panel loads when the config is read-only, policy defaults are applied to user settings, and OAuth auto-setup is refused before touching Stalwart when the config is read-only (#1248, #1249, #1250, thanks @chodid)
- **Accounts**: Restored sign-ins are remembered only when the restoring account is remembered, and contact and calendar data that arrives after switching accounts is dropped instead of landing in the other account
- **Plugins**: api.email.get reads a listed message of a shared account and no longer reads mail of other connected logins (#1273, #1274, thanks @alyyousuf7)
- **Plugins**: A plugin slot's callbacks keep working when its props change while it loads (#1266, thanks @dedoitalia)
- **Plugins**: Plugin dropdown messages are checked before the host draws them
- **Lite**: Demo portraits load from the mount prefix so a bundle under a subpath stays self-contained, and the dev server stays inside its export directory
- **Translations**: German strings that still showed in English (#1285, thanks @dealerweb), contact field types and more French strings

## 1.15.0 (2026-10-15)

1.15.0 opens the plugin system up: plugins can add UI in most places of the app, hear and stop most actions, and use accounts and API keys through the server without seeing them, and users can install their own plugins once an admin has reviewed the code. Opening folders and messages is faster, with far fewer re-renders and requests. Calendars get default reminders, notifications can be muted per folder or account, and every sign-in is now remembered unless the admin shows the Remember me box.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **Notifications**: Folders and whole accounts can be muted from the folder context menu. A muted folder or account sends no push notifications and shows a muted mark in the sidebar (#1169, thanks @xnilsit)
- **Calendar**: Each calendar has default reminders, set in calendar management. New events start on them, an event that switches back to the defaults picks up the current ones, and the event popover lists every reminder (#1209, thanks @rich0)
- **Calendar**: Each reminder can be a notification or an email (#1209, thanks @rich0)
- **Accounts**: Shared mail accounts can be hidden from the sidebar, from their context menu or under Settings > Layout (#1228, thanks @chodid)
- **Mail**: The prompt before deleting several messages can be turned off (#1225, thanks @mmomjian)
- **UI**: In Mountain View, several messages of a conversation can be open at once, the compose window stays open while reading other mail, and the selection is kept while reading a message (#1222, #1229, #1231, thanks @mmomjian)
- **UI**: Ctrl+K opens a command palette, and a notifications panel collects plugin notifications and app errors
- **Admin**: "Custom From Address" under Admin > Policy turns off the free-text sender address in the composer, so users can only send as their identities
- **Admin**: Without a configured SESSION_SECRET, one is generated on first start and kept in data/admin-state. Keep that folder on a persistent volume
- **Plugins**: Users can install their own plugins from Settings > Plugins when the admin allows uploads. The server reads the manifest and code itself, the admin reviews the actual code in the Plugins tab before approving, and the approval is checked again on every start. Settings lists in plain words what each plugin may do
- **Plugins**: Plugins can add UI to the message list, reader, composer, sidebar, top bar, calendar, contacts, tasks, files and settings, and pages of their own with a navigation entry. Every area has its own permission
- **Plugins**: Plugins are told about sign-in, navigation, mail, folder, calendar, contact, task, file, template, identity, filter, preference and theme changes, and can stop most of them
- **Plugins**: Plugins can read messages and folders, move and archive messages, open a filled-in composer or a reply, edit the message being written, save drafts, read and change events and tasks, and manage templates, signatures and the out-of-office reply
- **Plugins**: Users connect accounts for plugins in a dialog the plugin can't read, and plugins use those accounts and admin-set API keys through the server without seeing them
- **Plugins**: The UI kit gives plugins the app's own controls and dialogs, plus side panels, detail rows, colour dots, labelled check boxes and a change preview
- **Plugins**: Marketplace installs check the extension directory's signature

### Changes

- **Login**: The Remember me box is hidden by default and every sign-in is remembered. Set LOGIN_SHOW_REMEMBER_ME=true to show the box again
- **Performance**: Opening a message, switching folders and searching render much less. Message rows, the folder sidebar and the reading pane only redraw what changed, a visited folder reopens without reloading, and a message starts loading when the mouse is pressed on it
- **Performance**: Login loads the mailboxes and first page once instead of twice, the mail view's code loads while the login form is shown, and large HTML messages open with one request instead of two
- **Performance**: Search results show before their highlighted excerpts arrive, and the list stays on screen while a search runs

### Fixes

- **Send**: Attachments stay sendable after the server's upload time limit runs out (#1243, thanks @lemourin)
- **Send**: Uploads over 10 MB that pass through the server, such as office documents saved from the editor, are no longer cut off
- **Login**: The sign-in response stays small enough for proxies when OIDC tokens are large, so logins on a subdomain no longer fail with a 502 (#1237, thanks @kadogams)
- **Login**: Lite reloads into the login page instead of a missing route
- **Mail**: The storage quota counts against the soft limit when the server sets one (#1242, thanks @somus)
- **Mail**: The All mail and All unread views leave out a server's own "all" mailbox (#1241, thanks @somus)
- **Mail**: Contacts, filters, calendars and files are only offered for shared accounts that support them (#1239, thanks @somus)
- **Mail**: User folders named like system folders, such as "Spam reports", get the plain folder icon (#1235, thanks @dlrudie)
- **Mail**: ISO timestamps are no longer offered as verification codes (#1236, thanks @mmomjian)
- **Mail**: Shift-click selects the rows shown between the two ends instead of messages in other conversations from that time span (#1230, thanks @mmomjian)
- **Mail**: The message list no longer reorders or repaints when switching accounts, and the loading skeleton no longer flickers after a reload or account switch
- **Mail**: In Mountain View, a message opens together with its conversation, and threads open as a conversation on the phone (#1223, #1224, thanks @mmomjian)
- **Identities**: A new identity is created without blank signatures (#1240, thanks @somus)
- **Composer**: A cell range pasted from Excel becomes a table instead of an image (#1233, thanks @soringabrielalbu)
- **Composer**: Text typed under the signature stays when the signature is swapped or removed, and picking a From address without a signature removes the old one
- **Composer**: Dropped files no longer insert their path into the message body
- **Composer**: The top and bottom bar buttons are easier to hit on a phone
- **Calendar**: Invitations and replies carry the sender's Message-ID
- **Contacts**: The contact name stays readable when the detail pane is narrow
- **UI**: The iOS app gets its full screen height back after resuming (#1226, thanks @mmomjian)
- **UI**: An attachment's download and menu buttons show when the keyboard reaches them
- **Plugins**: A message is never sent when a plugin that checks it before sending fails or does not answer, and plugins can no longer block or stall sign-out
- **Plugins**: Privileged plugins need a signed bundle, plugin network access is limited to the origins in the manifest, plugin bundles are only served to signed-in users, and slot plugins only get messages, events or contacts with the matching read permission
- **Plugins**: Plugin and theme packages are checked the same way on every install path, marketplace bundles whose id differs from the directory entry are refused, and Theme API v2 themes install from the admin page and the marketplace
- **Plugins**: A deleted or disabled theme is no longer forced, an extension keeps its admin state on re-upload, and a plugin's stored data is cleared when the admin removes it
- **Plugins**: Plugins start once on every page, get their default settings, follow setting and language changes without a reload, and lay out right-to-left in Arabic, Hebrew and Persian
- **Plugins**: Actions a plugin stopped are no longer reported as done
- **Plugins**: Plugin buttons and panels fold away in narrow composers, toolbars and phone layouts instead of overlapping, and plugin frames keep the app's theme in dark mode
- **Translations**: The new plugin, calendar reminder and notification strings are translated, and "composer" and the certificate subject are no longer translated as a music composer and an email subject

## 1.14.2 (2026-10-12)

1.14.2 brings Mountain View closer to Gmail: the open message shows the whole conversation, replies are written in place under it, and a side panel holds calendar, tasks and contacts. Tasks can now be moved into calendars shared with you, and the "Date sent" list order works again.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **UI**: In Mountain View, the open message shows the whole conversation around it, and replies are written in place under the conversation instead of in a separate window
- **UI**: Mountain View has Gmail's side panel with calendar, tasks and contacts, and its advanced search form
- **UI**: Mountain View's message menu has Find emails from, and the Move to menu in the bulk actions can be searched

### Changes

- **UI**: Mountain View looks more like Gmail: the content sits on a rounded card over a tinted canvas, the navigation has a Labels section, and the message rows, open message toolbar, compose window, account card, message menu and bulk actions follow Gmail's layout and order. The keyboard shortcuts sit behind a help button in the top bar

### Fixes

- **Mail**: The "Date sent" list order sorts by date sent again instead of falling back to date received (#1219, thanks @Area128)
- **Mail**: In Mountain View, the dark backdrop behind a message body spans its full width
- **Tasks**: Tasks in calendars shared with you show up, and tasks can be created in, moved into, edited and deleted in those calendars (#1204, thanks @mmomjian)
- **UI**: Mountain View's panes no longer slide when animations are turned off (#1215, thanks @mmomjian)

## 1.14.1 (2026-10-11)

1.14.1 fixes plain-text and unstyled messages showing on a gray background in dark mode after the 1.14.0 dark mode rewrite.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Fixes

- **Mail**: In dark mode, plain-text and unstyled messages use the app's background again instead of a gray box

## 1.14.0 (2026-10-11)

1.14.0 adds Mountain View, an optional layout with a top bar and a wide search field, and gives the Files app and the calendar a new layout. Dark mode now recolours messages instead of inverting them, so brand colours stay as sent. Push can be turned on for several accounts at once, and the account list can be backed up encrypted and restored on another device. The composer got a long round of send fixes. With several accounts open, batch actions no longer hit another account's message that happens to share an id with the selected one.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **UI**: Mountain View is an optional layout, chosen under Settings > Layout > Interface layout. On desktop it has a top bar with a wide search field, an apps grid and the account avatar in place of the left rail, a Compose pill, a docked compose window, an account popover with unread counts per account, and j/k, x and g shortcuts. Calendar, Contacts, Files and Settings use the same top bar. The default layout is unchanged (#1168, thanks @lucamzanon)
- **Files**: The Files app is laid out like Contacts and Calendar: a sidebar with a New menu, the folder tree, Starred, Recent and Shared with me, a header with breadcrumbs, search, sort and a list/grid switch, a details panel, right-click menus in the sidebar and arrow-key navigation. On touch, a tap opens and a long press selects. Folders in the tree can be renamed and deleted, recent files open in their folder, and the view, sort and hidden-files settings now apply
- **Files**: Image previews in Files and in attachments zoom with the wheel or a pinch, pan by dragging or with the arrow keys, switch between fit and full size on double-click, and close on a click beside the image
- **Files**: Uploads show as a toast with their progress and a Cancel button. The large file warning is gone
- **Calendar**: On wide screens, clicking or dragging over empty time opens a quick editor next to the slot, and clicking an event opens a card with edit, delete and more actions. Busy month cells show "+N more", the agenda lists each day as a row with the date beside its events, and the dates in the week header open that day. Calendar lists in the sidebar fold away and show their options on hover. Phones keep the full editor
- **Push**: The notification settings list every connected account and turn push on or off for several of them at once, with a single browser permission prompt (#1054, thanks @lucamzanon)
- **Accounts**: Users with several accounts can save their account list on the webmail server, encrypted in the browser with a password they choose, and restore it on another device. No mailbox passwords are stored. Admins turn it on with "Account List Backup" under Admin > Policy (#1201, thanks @lucamzanon)
- **Filters**: The folder context menu runs a saved rule on the messages already in that folder (#1166)
- **Composer**: Schedule send offers tomorrow at 8:00, tomorrow at 13:00 and next Monday at 8:00 as one-click times
- **Settings**: The language picker has a search field and flags, and every date format and region option shows a live sample
- **Plugins**: A plugin can run a message-list search with a JMAP Email filter (#1024)
- **Plugins**: Calendar event actions get the event's uid and attendees, and the form-save hook now fires and can change the meeting link that is saved with the event (#1202, thanks @siennathesane)

### Changes

- **Mail**: Dark mode recolours messages instead of inverting them. Light backgrounds are darkened in their own hue, brand colours and dark fills stay as sent, and text only changes when it lacks contrast. A message's own dark mode styles follow the app theme instead of the system's
- **Mail**: A folder opened before shows its messages at once and refreshes them in the background. A failed load leaves them on screen (#1195, thanks @lucamzanon)
- **Composer**: On a phone, the formatting toolbar folds away behind a Formatting button and its buttons are larger. The send options sit together in one menu
- **Files**: File sizes are rounded the way people read them, like 67 KB or 2.1 MB

### Fixes

- **Mail**: In views that merge several accounts, selecting a message no longer also selects a message with the same id in another account. Batch delete, move, archive, copy, mark read, tag and spam act only on the ticked messages, each through its own account. Before, a permanent delete could remove the other account's message (#1061, thanks @lucamzanon)
- **Mail**: A message with two spaces in a row in its subject no longer freezes the tab (#1193, thanks @dealerweb)
- **Mail**: Blocking remote content no longer drops a message's style sheets, so messages keep their layout before images are loaded
- **Mail**: The list shows no paperclip on a message that only has inline images
- **Mail**: The "via" badge is hidden when it repeats the sender's name, and a draft shows one Edit button
- **Send**: Signed and encrypted messages reach Bcc recipients (#1206)
- **Send**: After a plugin send, such as S/MIME, the composer closes, and a failed plugin send keeps the draft (#1207)
- **Send**: A failed send removes its unsent copy from Drafts and explains the failure in plain words. A send while offline says so and keeps the message
- **Send**: Typed addresses are split on commas, and a message with an invalid address is not sent. The address field marks which ones to fix
- **Send**: Undo send disappears once the delay is over and says so when an undo fails
- **Send**: Discard deletes the draft, also one reopened from Scheduled, and closing an autosaved draft no longer asks about unsaved changes
- **Send**: The missing subject warning comes once per message, and the scheduled time shows its date, rounded to the minute
- **Composer**: Tabbing into a reply or forward keeps the quoted message, and tabbing into a new message starts at the top of the body
- **Composer**: A reply opens with the caret in the body, and the composer is titled Reply, Reply All or Forward instead of New Message
- **Composer**: A reopened draft takes its text from the message body only. An attached .csv or .txt no longer turns up as the message text (#1213, thanks @shukiv)
- **Composer**: A long attachment list scrolls instead of pushing the Send button out of view (#1212, thanks @shukiv)
- **Composer**: The plain-text part of sent mail marks quotes and list items, and the signature has one separator
- **Composer**: Enter adds the highlighted suggestion instead of the typed text, and the suggestions close once the address is added and line up with the typed text. On a phone they span the whole row and show the name above the address
- **Composer**: Body text no longer shows through the pinned formatting toolbar (#1200, thanks @lucamzanon)
- **Composer**: On a phone, sending a new message returns to the message list, and the Continue draft banner no longer flashes after a send
- **Composer**: Bitwarden no longer offers logins in the recipient fields, the mail search box or the event participant field
- **Login**: A remembered sign-in survives a server timeout or an origin switch during restore instead of signing out (#1167)
- **Login**: Signing out of one account keeps the other accounts, and a reload with only accounts awaiting sign-in shows the login page instead of a connection error (#1201, thanks @lucamzanon)
- **Login**: A reload without "Remember me" no longer reports an expired session
- **Unified**: Switching to another account keeps the unified mailbox on (#1144, thanks @lucamzanon)
- **Push**: Push is renewed for every connected account, not only the active one, so accounts no longer stop notifying after seven days. The all-accounts panel shows each account's real state and why an account failed (#1054, thanks @lucamzanon)
- **Filters**: Forward is hidden in filter rules when the server allows no redirects (#1208)
- **Calendar**: Save is blocked while a plugin's form-save hook runs, so a double press no longer creates the event twice (#1202, thanks @siennathesane)
- **Calendar**: Participant suggestions are no longer cut off by the event form
- **Files**: Canceling an upload stops the file in flight and says the upload was canceled instead of counting every file as done
- **Files**: A drag selection keeps its items after letting go, and Files shows a loading state instead of "No files yet" before the first listing
- **Files**: Read-only documents open in ONLYOFFICE without the -103 warning (#1187)
- **Contacts**: The contact popover shows the sender's name when the saved contact has none, and Contacts shows placeholders instead of "No contacts yet" while loading
- **UI**: The close and back buttons in the composer and conversation view have names for screen readers, and the composer toolbar buttons are labelled
- **UI**: Reply All stays on one line in the conversation view, and the welcome banner gives touch tips on a phone
- **Translations**: The new composer, send, Files and filter strings are translated

## 1.13.0 (2026-10-07)

1.13.0 turns the vacation settings into an Out of Office page that can also forward mail, lets filter rules run only for a date range, and copies messages into another connected account. Files from the Files app can be attached in the composer, tags can be set on many messages at once and folders moved in bulk. Messages whose sender can't be verified now carry a warning. It also stops one account's settings and templates from carrying over to the next account signed in on the same browser.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- Anonymous
- Anonymous

**Monthly**

- [@naokton](https://github.com/naokton)
- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Settings**: Signing out and then signing in with another account in the same browser no longer shows the previous account's settings, tags and templates, and no longer saves them to the new account's synced settings (#1185)

### Features

- **Mail**: A message whose sender fails the From domain's checks, or that passes neither SPF nor DKIM, shows a warning above the message and a badge next to the sender. "Always trust this sender" is not offered for it
- **Mail**: "Copy to account..." in the message menu files a copy in a folder of another connected account and leaves the original where it is. Copies keep their original date (#1150, thanks @lucamzanon)
- **Mail**: The selection toolbar and the right-click menu put a tag on, or take it off, every selected message at once (#1077)
- **Out of office**: The vacation settings are now an Out of Office page: the period on top, then the automatic reply and forwarding, each with its own switch. Forwarding works with or without the reply, never forwards spam and can keep a copy in the inbox. The reply can go to all senders, internal senders only or external senders only (#1152, thanks @dealerweb)
- **Filters**: A rule can be limited to a period, and the rule list shows whether it is scheduled, active or expired (#1152, thanks @dealerweb)
- **Filters**: The new "All messages" condition matches every message (#1154, thanks @dealerweb)
- **Composer**: "Attach from Files" attaches files from the Files app, including files shared with you, without downloading and uploading them again (#1179)
- **Composer**: Typing @ in the message body offers the To and Cc recipients and inserts the chosen one's first name. Bcc recipients are never offered. "Mention recipients with @" in the composer settings turns it off (#1134, thanks @dealerweb)
- **Folders**: The folder settings can select several folders, with Shift+click for a range, and move them together under another folder or to the top level (#1173)
- **Calendar**: The day and week views can be limited to working hours, and the week view can leave out non-working days. Events outside the visible hours are counted at the top and bottom of each day and open from there, and a button in the view shows all hours (#1164)
- **Login**: `LOGIN_SHOW_TOKEN_LOGIN=true` offers "Sign in with an access token", for JMAP servers that take API tokens instead of passwords, such as Fastmail
- **Login**: A server in `JMAP_SERVERS` whose `oauth` block has both a `clientId` and a `buttonLabel` gets its own sign-in button on the login page, even while OAuth is off globally. This allows a "Sign in with Google" button for a Gmail bridge next to servers that use passwords (#1135, thanks @lucamzanon)
- **UI**: The browser tab title names the active account, as in "Inbox - alice@example.com - Webmail", and Settings, Calendar, Contacts and Files set their own title. Turning off "Subject in Tab Title" under Admin > Policy keeps message subjects out of the title, and with it out of the browser history (#1186, thanks @oguzyilmaznet)
- **Unified**: While logins reconnect after a page load, the "All accounts" header shows how many are already counted, such as "4/10" (#1140, thanks @lucamzanon)
- **Push**: A message that reaches several of your accounts rings once. For 30 seconds after an alert, notifications from your other accounts arrive silently (#1141, thanks @lucamzanon)
- **Server**: `SOURCE_CODE_URL` points the source code link in Settings > About at the code of a modified build, as AGPL section 13 asks of anyone running one (#1161)

### Changes

- **Calendar**: The day and week views show 08:00 to 20:00 by default. "Limit visible hours" in the calendar settings changes the range or turns it off (#1164)
- **Tags**: Tag views and their counts leave out messages in Trash and Spam (#1156)
- **Mail**: In a shared mailbox, the Move menus list that mailbox's folders first and your own folders after them, under your account name (#1149)
- **Dependencies**: sharp 0.35.5 and source-map-js 1.2.2 (npm audit)
- **Docs**: CONTRIBUTING.md explains what belongs in core and what in a plugin, and which changes need an agreed issue before a pull request

### Fixes

- **Mail**: Attachments, inline images and .eml downloads of messages in shared folders are fetched from the account that owns them. On Cyrus they failed with "failed to find blob by id" (#1188, thanks @VasilisNtovolos)
- **Mail**: Archive creates an Archive folder when the account has none, instead of only reporting that it is missing (#1176, thanks @cybersmurf)
- **Mail**: Opening the webmail starts in the inbox instead of a folder from an earlier visit, such as Trash
- **Mail**: Opening another folder, tag, account or search starts the message list at the top instead of where the last one was scrolled to (#1138, thanks @dealerweb)
- **Mail**: Previews no longer start with a style sheet ("@media screen and ...") in the message list and in push notifications (#1136, thanks @lucamzanon)
- **Search**: Searching from the unified All mail view finds sent mail too
- **Send**: A draft saved without a subject reopens with an empty subject, so Send warns about it again instead of sending "(No Subject)" (#1189)
- **Send**: When the server does not confirm that a message was sent, the draft is kept and the composer asks you to check Sent before sending again (#1019, thanks @lucamzanon)
- **Send**: A message the server refuses shows the server's reason instead of "Invalid reference to non-existing object"
- **Send**: A forward sent from another account's address no longer fails with `blobNotFound`. Its attachments and inline images are copied to the sending account first (#1142, thanks @lucamzanon)
- **Push**: Push turns itself back on when the browser lost its subscription, retrying at most every 15 minutes (#1147, thanks @lucamzanon)
- **Push**: The notification settings check push again when you come back to the tab, so push turned off in the browser or another tab no longer shows as on (#1148, thanks @lucamzanon)
- **Push**: When the new message cannot be read, the notification no longer announces another unread message from the Inbox in its place, and a failed lookup shows a generic notification instead of none (#1041, thanks @lucamzanon)
- **Filters**: "Stop processing further rules" also stops after "Delete silently" and "Reject", so later rules no longer file the message. Rules whose name contains double spaces, a tab or a trailing space no longer gain a copy on every save, and the copies earlier saves left are removed (#1153, thanks @dealerweb)
- **Filters**: The forwarding limit counts the forwards one message can collect, instead of adding up every enabled rule, and warns when the rule order lets one message go over it (#1155, thanks @dealerweb)
- **Filters**: A condition with several values wraps inside its card in the expanded rule view (#1139, thanks @dealerweb)
- **Filters**: An open rule dialog or Sieve editor, and what was typed in it, survives a filter change from another tab or device (#1162, thanks @dealerweb)
- **Templates**: A tab or device that had not reloaded no longer deletes templates created elsewhere when it saves its settings
- **Calendar**: Duplicating an event keeps its meeting link (#1170)
- **Calendar**: The Calendar Agenda plugin shows events from shared and group calendars (#1175, thanks @cybersmurf)
- **Files**: Folders shared with you can be opened, and your own folders shared, in both folder layouts (#1181)
- **Files**: Office editing works behind a reverse proxy where the editor and the browser reach the webmail at different addresses. The WOPI client URL may be an internal address (#1130)
- **Login**: When Stalwart accepts a password and TOTP code but refuses to issue tokens, the login page points at the OAuth client settings instead of opening the browser's own sign-in dialog and reporting a wrong code
- **Branding**: With `APP_NAME` set, the authenticator app entry for two-factor sign-in, the About card and the Files preview use the configured name and logo (#1177, thanks @cybersmurf)
- **UI**: Text fields in dialogs keep the focus when the page behind updates, which happened every 30 seconds and on new mail (#1162, thanks @dealerweb)
- **UI**: Buttons, menu items, tabs and other controls show the pointer cursor again (#1184, thanks @gwku)
- **UI**: The account group labels in the From dropdown are readable in dark themes (#1157, thanks @dealerweb)
- **Translations**: Czech is fully translated (#1174, thanks @cybersmurf), and missing placeholders are restored in Persian, Hebrew, Hungarian, Mongolian and Slovak (#1165, thanks @owgreen-dev)

## 1.12.0 (2026-09-30)

1.12.0 lets you create filter rules straight from a message, offers the code from sign-in mail for one-click copying, and gives a phone linked with "Link Mobile App" a sign-in of its own, for every kind of account. Search now leaves Spam and Trash out by default, and emptying an ordinary folder moves its mail to the Trash. Browsers with many logins start up much faster. It also contains three security fixes, so please update.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous

**Monthly**

- [@yerTools](https://github.com/yerTools)
- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Auth**: The password+TOTP login no longer sends the webmail's OAuth client secret to a mail server the user chose when custom JMAP endpoints are allowed. Only admin-configured servers get it
- **Auth**: The identity provider round trip for "Link Mobile App" can no longer sign the browser in as whichever account answered it, and a re-authentication the provider answered from an existing session instead of a fresh login is refused
- **Mail**: Opening a previewed SVG attachment in a new tab no longer runs the sender's script in the webmail origin

### Features

- **Mail**: A "Rules" entry in the message right-click menu creates filter rules from the message: always move mail from its sender, domain or mailing list, mark it read, tag it, or block the sender. A new rule can also run on the messages already in the folder, and it can be undone from the toast
- **Filters**: The rule editor suggests conditions from the message it was opened from (subject, recipients, List-Id, sender domain), and the new "is the address" and "has the domain" conditions match an address exactly
- **Mail**: Codes from sign-in and confirmation mail show as a copy chip in the message, and in the list for a day. "Show Verification Codes" in settings turns it off
- **Mail**: In the unified view, rows can be tinted with their account's color instead of showing the account dot, and tags this browser has no definition for, such as ones set by a server-side filter, get a color of their own instead of grey (#1052, thanks @lucamzanon)
- **Search**: The folder dropdown shows subfolders indented under their parents
- **Composer**: Pasted plain-text lines that start with "- ", "* ", "• ", "1. " or "1) " become real lists
- **Calendar**: The event popover finds the join link of Teams, Zoom, Meet, Webex, Jitsi, Whereby and GoTo meetings in the location or description, and the location opens in maps, with a copy button next to it (#1095, thanks @lucletoffe)
- **Server**: `LIBRETRANSLATE_API_KEY_FILE`, `BULWARK_JWT_AUTH_SECRET_FILE`, `BULWARK_STALWART_MASTER_USER_FILE` and `BULWARK_STALWART_MASTER_PASSWORD_FILE` read these secrets from files, and the admin config accepts `oauthClientSecretFile` and `sessionSecretFile` (#897, thanks @Cameo007)
- **Plugins**: `PLUGIN_SIGNING_KEY_FILE` points at an existing Ed25519 key for signing managed plugin bundles, for read-only secret mounts (#996, thanks @mulatta)
- **Releases**: Container images and release files come with a signed build provenance attestation, and the standalone tarballs get a `.sha256`. The README explains how to check them with `gh attestation verify`

### Changes

- **Search**: Search leaves out Spam and Trash unless "All folders" is picked in the folder dropdown. A search started in Spam or Trash searches that folder
- **Mail**: Emptying a folder other than Trash or Junk moves its mail to the Trash, unless deleted mail is set to be removed permanently
- **Mobile app**: "Link Mobile App" is offered for every account. Password and password+TOTP accounts confirm their password (and code) in the dialog. The phone gets a sign-in of its own, so signing out in the browser no longer signs it out, and a sign-in link to copy sits next to the QR code. Failed password attempts are limited per account
- **Calendar**: Events are drawn as solid blocks of their calendar's color; declined and cancelled events are outlined
- **UI**: Success and info toasts are plain cards; only errors and warnings are colored
- **Performance**: With many logins, the browser restores them four at a time and no longer reloads every login's folders, identities and push connections each time one of them connects (#1132, thanks @lucamzanon)
- **License**: An additional permission under section 7 of the AGPL allows distributing apps built from this code through app stores. It is provisional until every earlier contributor has agreed ([consent request](https://github.com/orgs/bulwarkmail/discussions/1113)) and applies in full to contributions made since 30 September 2026
- **Docs**: Guidelines for AI-assisted contributions in the README and CONTRIBUTING.md

### Fixes

- **Mail**: Clicking a folder's unread count lists only that folder's unread mail, not unread mail from every folder of every account
- **Mail**: In "unread first" lists, a message you open stays in place until you open another
- **Mail**: The message list no longer flashes a reload right after the page opens
- **Mail**: On tablets, the message list comes back when the reading pane empties, for example after the open message is deleted or moved
- **Mail**: Dividers between rows no longer disappear at 125% or 150% display scaling
- **Mail**: The unread dot is centred on the sender avatar
- **Mail**: Attachments declared with a type the browser cannot show, such as `application/x-as400attachment` from IBM i systems, `application/x-pdf` or a catch-all type, preview according to their file name (#1127, thanks @dealerweb)
- **Send**: Recipients the server refuses at send are reported. When it refuses all of them, the message stays open as not sent; otherwise a warning names the refused ones (#1123)
- **Composer**: The message body stays reachable in short reading panes, such as the bottom reading pane on a laptop (#1114)
- **Composer**: Pasted plain text keeps its blank lines
- **Push**: A notification link waits for a login that is still reconnecting instead of reporting the account as signed out, opens the folder of the right account, and no longer pulls you away from something you opened in the meantime (#1131, thanks @lucamzanon)
- **Push**: A browser subscribed with another VAPID key resubscribes on its own, and Firefox can turn push on again when it cannot read its old subscription (#1121, thanks @shukiv)
- **Calendar**: Dragged events no longer disappear: all-day events moved in the month view keep their start, and occurrences of recurring events with a UTC start, as in Google Calendar exports, no longer shift by the time-zone offset (#1119)
- **Calendar**: A failed calendar fetch no longer hides every calendar or leaves only the birthday calendar selected
- **Calendar**: The all-day area of the week view is sized from the visible week, stacks each day's tasks under its all-day events, and collapses to three rows with a toggle (#1122, thanks @sanitz)
- **Calendar**: The Save button shows while an event is saving, and a save refused for its length says so (#921, thanks @texchi2)
- **Calendar**: Invitations no longer carry blank participant names or an empty description (#748, thanks @lucletoffe)
- **Files**: Files shared with you open and save in the office editor (#1094)
- **Files**: Office editing works behind a reverse proxy at a sub-path (`NEXT_PUBLIC_BASE_PATH`) (#1101, thanks @dealerweb)
- **Accounts**: Adding a sixth account through server-side SSO no longer overwrites the first account's sign-in
- **Mobile app**: The app's "Sign in via webmail" keeps working past the first token expiry when the webmail uses a confidential OAuth client or an identity provider on another host
- **Admin**: Admin sign-in works over plain HTTP. The admin cookie's Secure flag follows the request, or `COOKIE_SECURE` when it is set (#1063, thanks @lucamzanon)
- **Admin**: The OAuth scope fields show the actual default scopes, which do not include `offline_access` (#1126)
- **Lite**: SSO sessions survive a page reload with identity providers such as Rauthy that refuse an early token refresh (#552)
- **UI**: The app retries loading its configuration after a timeout or a failed request instead of staying broken (#1112, thanks @theLucius7)
- **Docker**: The image builds from a remote Git context (#1118)

## 1.11.2 (2026-09-26)

1.11.2 fixes the Docker image and the standalone tarballs of 1.11.1, which did not start. It contains all the security fixes from 1.11.1, so please update.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- [@windsource](https://github.com/windsource)

**Monthly**

- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Fixes

- **Docker**: The server starts again. 1.11.1 excluded `data/` from the standalone build with a pattern that also dropped Next.js's own metadata modules, so the Docker image and the `bulwark-standalone-*` tarballs failed on startup. `npm start` and Bulwark Lite were not affected

## 1.11.1 (2026-09-26)

1.11.1 is a security and bug-fix release. It fixes four reported vulnerabilities, two of them critical, and the findings of a security audit. Please update.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- [@windsource](https://github.com/windsource)

**Monthly**

- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Admin**: Only a Stalwart superuser gets into the admin dashboard. The admin probe accepted Stalwart's default tenant-admin role, so the administrator of a single tenant was signed into a dashboard that configures the whole instance (GHSA-v6hr-cmxm-pv73, thanks @douwezijlstra-frl)
- **Admin**: Admin status is only taken from an admin-configured server. A context cookie minted while custom JMAP endpoints were allowed let a user-chosen server keep answering the admin probe after the switch was turned off (GHSA-j867-89p4-v8hm, thanks @Vip3r-MC)
- **API**: Cross-origin writes are refused on the JMAP passthrough and every other cookie-authenticated `/api/` route, not only `/api/auth/*`. A page on a same-site sibling origin could run arbitrary JMAP as the signed-in user. The gate also decides on the decoded path, so `/api/%61uth/...` no longer skips it (GHSA-9mvj-98f5-9q6g, thanks @kah-ja)
- **Admin**: Admin sign-in attempts are also capped at 50 per 15 minutes across all clients, because a forged `X-Forwarded-For` got a fresh per-IP budget when no reverse proxy is in front (GHSA-7pj2-232x-6698, thanks @richardweinberger)
- **Admin**: Impersonation no longer puts the Stalwart master password into the session cookie. The webmail creates an app password on the target mailbox that expires after 8 hours and is revoked on sign-out, and a used impersonation link is refused after a restart or on another replica
- **Mail**: A sender can no longer fake a DMARC or DKIM pass in the security badges, with a crafted envelope address or an `Authentication-Results` header of their own
- **Mail**: Opening an SVG attachment's thumbnail on its own no longer runs the sender's script in the webmail origin
- **Mail**: Remote content stays blocked in the mobile conversation view, the `.eml` attachment preview, the quoted original of a reply or forward, the print view, and for URL spellings the filter missed (backslashes, CSS escapes, `image-set()`)
- **Mail**: Links in image maps (`<area>`) no longer keep `window.opener`
- **Mail**: A `mailto:` unsubscribe goes to the single address in the link, and the confirmation shows recipient, subject and body before sending
- **Mail**: A crafted `winmail.dat` no longer freezes the tab
- **Composer**: A sender name containing a quote can no longer add a recipient to a draft
- **Filters**: Rule names, header names and sizes are escaped, so rules from plugins or imported filter sets cannot add commands such as `redirect` to the Sieve script
- **Plugins**: Hooks and slots need a declared permission, like the host API does. `http.post` can no longer reach the JMAP passthrough, `/api/admin/*`, `/api/settings` or other credentialed routes, and plugin storage is kept per account and deleted on sign-out
- **Themes**: The theme CSS sanitizer no longer lets remote resources through (`url(//host)`, CSS escapes, `image-set()`, `@font-face` sources), and theme CSS can only target `:root` and `.dark`, also when a plugin transforms it
- **Files**: WOPI file downloads are always served as inert attachments, so a blob typed `text/html` cannot run script in the webmail origin
- **Server**: The SSRF guard also blocks loopback beyond `127.0.0.1`, CGNAT, benchmark, multicast and reserved ranges, and NAT64, 6to4 and Teredo addresses that wrap an internal IPv4 address. Telemetry targets are checked at connect time, and OAuth token and revocation requests never follow redirects
- **Auth**: Synced settings are keyed on the account a bearer token belongs to, so on a multi-domain server `john@b.example` can no longer read the settings of `john@a.example`
- **Auth**: Wrong passwords tried through the login pre-check are limited, so the route can no longer be used as a password oracle or trip Stalwart's ban against the webmail itself
- **Auth**: Signing out ends office editor sessions opened in that browser, and a full sign-out clears search history, open tabs, Files recents, staged plugin uploads and the other accounts' leftovers, also in other open tabs
- **Auth**: Signing out when another account's restore had failed no longer leaves that account resumable
- **Auth**: The failed TOTP login no longer passes on a user-chosen server's error body
- **Server**: Visitors who are not signed in no longer get detailed health data, the pending advisory text, the plugin list, the full admin policy or every server's domain list
- **Server**: The setup token is passed in the URL fragment, so it stays out of access logs, referers and history
- **Server**: Not-found pages outside the app tree cannot be framed, `ALLOWED_FRAME_ANCESTORS` never applies to the admin dashboard or setup, and sibling subdomains can no longer widen the sidebar-app `frame-src`
- **Server**: Favicons are only served as raster images
- **Docker**: Runtime state and secrets (`data/`, `local-data/`, `.env`) stay out of the standalone build and the image, and the mock JMAP server can no longer be switched on in a release build
- **Lite**: Sign-out revokes the refresh token, and a failed token login no longer keeps the password in `sessionStorage`
- **Lite**: Every static page gets a CSP that allows only its own inline scripts, the Stalwart bundle refuses to run inside a foreign frame, and the Stalwart install instructions use a tagged release with a published `.sha256` instead of `releases/latest`

### Features

- **Calendar**: Tasks with a due date show in the month view (#1107)

### Changes

- **Plugins**: Hooks that change outgoing mail need `email:send`, and display takeovers need `email:render-takeover`. Plugins that don't declare them lose those hooks
- **Themes**: Theme CSS keeps only `:root` and `.dark` rules plus `@font-face`, `@keyframes`, `@media` and `@supports`. Every `url()` except a `#fragment` is removed
- **Admin**: Impersonated sessions end after 8 hours, and sessions minted by earlier versions are signed out
- **Server**: `/api/health?detailed=true` needs a session

### Fixes

- **Mail**: The inbox keeps rendering when a message has an unparsable date (#1099)
- **Mail**: A folder no longer switches back to the unified inbox while it loads (#1102, thanks @guisea)
- **Mail**: Replies in the unified inbox come from the identity of the account that received the mail (#1104)
- **Mail**: Mail deleted during a list refresh no longer reappears (#966)
- **Mail**: The message list no longer jumps while attachment chips load
- **Mail**: Scrolling the unified inbox, cross-account views, tag views and "All folders" search no longer skips messages
- **Mail**: A failed message-list read keeps the list on screen instead of showing an empty folder
- **Mail**: Marking read, starring, tagging, emptying a folder and cancelling a scheduled send report it when the server refuses them
- **Mail**: Tagging and pinning write only the keywords that change, so they no longer mark mail unread that was read on another device
- **Mail**: New mail and folder changes keep arriving for users with seven or more shared accounts
- **Send**: A dropped connection can no longer send a message twice
- **Send**: Undo and edit of a message sent from a group identity act in the group's own account
- **Composer**: A reply draft stays in its thread when it is re-opened or undone
- **Composer**: An open draft stays on its own account across an account switch
- **Accounts**: Quick account switches no longer mix up identities, so replies go out with the right From address
- **Accounts**: Folders, filters and the account security page no longer show the previous account's data after a switch
- **Accounts**: Settings sync turns back on after signing out of one of several accounts
- **Push**: A notification opens its message in the account it came from
- **Calendar**: Events you declined show struck through (#1110)
- **Calendar**: Daily recurring events keep going past a DST gap
- **Calendar**: iCal subscriptions stay with the login that created them, so refreshing or removing one no longer touches a calendar of another login
- **Auth**: SSO sign-in behind nginx no longer fails with a 502 when the cookies would overflow its header buffer (#1096)
- **Auth**: Sign-in and addresses work on internationalized domains (#1100)
- **Lite**: A rate-limited token endpoint no longer signs you out
- **i18n**: The dark/light mode titles and the "Themes" settings tab are translated in every language (#1105, #1106, thanks @dulinux), and so is the themes settings panel
- **i18n**: Updated Portuguese (Brazil) translation (#1106, thanks @dulinux)

## 1.11.0 (2026-09-23)

1.11.0 introduces **Bulwark Lite**, a static build of the webmail that runs without a Node server, and fixes many places where Bulwark and Stalwart disagreed about mail, filters, calendars, contacts and files. It contains everything from the three 1.11.0 betas. The `latest` Docker tag moves to this release.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@windsource](https://github.com/windsource)

**Monthly**

- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **Lite**: Bulwark Lite, a static build that talks to the JMAP server straight from the browser. `npm run build:lite` builds it, and every release ships `bulwark-lite-<version>.zip` for any static web host
- **Lite**: `bulwark-lite-stalwart.zip`, a Stalwart Application bundle that picks up its mount prefix at runtime, with OpenID Connect login
- **Lite**: Container image `ghcr.io/bulwarkmail/webmail-lite` (#1081)
- **Themes**: "Flat fields" theme
- **Calendar**: Attendees can answer a single occurrence of a recurring event (#1086)
- **Mail**: Office attachments open read-only in the document editor, straight from the message, when a WOPI editor is configured (#1047)
- **Push**: Optional inbox-only push notifications (#983, thanks @guisea)
- **Mail**: Toasts for mail actions that gave no feedback, and an "email sent" toast after immediate sends
- **Filters**: "Keep a copy" option for forward actions
- **Filters**: Per-rule "Also move messages marked as spam" option
- **Admin**: Login page toggles in admin settings for the version, the 2FA code option, the heading and the subtitle (#1068)
- **Navigation**: Deep links resolve to the local instance

### Changes

- **Auth**: Signing out of an SSO account also signs out of the identity provider when it advertises an `end_session_endpoint` (#905). Set `OAUTH_END_SESSION=false` to keep the provider session, for example when other apps share it, and `OAUTH_POST_LOGOUT_REDIRECT_URI` to send users back to the webmail afterwards
- **Filters**: Move and copy rules leave mail that Stalwart marked as spam in Junk. Before, a rule such as "subject contains invoice" also collected phishing. "Keep" rules stay unguarded as the allow-list
- **Mail**: Search sends terms exactly as typed, without adding a prefix wildcard, in tag views too
- **Mail**: The message list loads attachment chips lazily, so large folders open faster (#1089)
- **Send**: Scheduled send is limited to 7 days, the most Stalwart accepts
- **UI**: Icon set migrated from Lucide to Tabler Icons
- **Docker**: Pre-releases no longer move the `latest` tags
- **Docs**: Most README details moved to the website docs, with new screenshots

### Fixes

- **Mail**: "All folders" search includes shared accounts (#1082)
- **Mail**: A search inside a tag view narrows the tag instead of replacing it (#1084, thanks @rotterp)
- **Mail**: Leaving an account drops a search folder scope that belongs to it (#1084, thanks @rotterp)
- **Mail**: A failed search shows an error instead of "No results found"
- **Mail**: In unified views, threads belong to the account that owns them (#1012, thanks @lucamzanon)
- **Mail**: A failed move between accounts no longer deletes the original
- **Mail**: "Mark all as read" marks every unread message instead of skipping pages past the first 500
- **Mail**: Mark as spam and not spam report moves the server refuses
- **Mail**: Unread-first order keeps bringing up unread mail past the first page
- **Mail**: The tag button in a row's hover actions opens the tag picker instead of clearing the message's tags (#1032, thanks @douwezijlstra-frl)
- **Mail**: Tag and tab counters no longer download every matching id
- **Mail**: Text in fixed-width tables wraps to the screen on iOS (#1020)
- **Mail**: Mail action toasts show again
- **Send**: A send the server refuses is reported as failed instead of sent. When only filing the sent copy fails, a warning says so, so the mail is not sent twice
- **Send**: A From override is also used as the envelope sender where the server accepts it. Where it doesn't, as on Stalwart, the composer says that the identity's address shows in the Return-Path (#1009)
- **Send**: Sending with an identity adds its Bcc addresses
- **Composer**: Attachments over the server's size limits are refused before upload
- **Composer**: A staged attachment is kept until its upload finishes
- **Filters**: Filters keep running while the auto-reply is on, and saving a filter no longer turns the auto-reply off
- **Filters**: "Mark read", "star" and "add label" reach mail that the same rule moves, and rules keep their target folder after it is renamed
- **Filters**: Forward actions respect the server's redirect limit (one on Stalwart) instead of being dropped without notice
- **Auto-reply**: A warning appears before saving an auto-reply that Stalwart would refuse as too long
- **Calendar**: Edits to a single occurrence stay on that occurrence and keep its details
- **Calendar**: Date ranges are queried in the right time zone, and long recurring series or more than 1000 events no longer leave the calendar incomplete
- **Calendar**: When the server refuses an event's invitations, you can save the event without sending them
- **Calendar**: Subscriptions that fail with "Not authenticated" name the cause, such as a mail server certificate the webmail server does not trust (#1073)
- **Calendar**: The subscription dialog no longer promises CalDAV URLs
- **Calendar**: The import dropdown opens above the day and week views (#1049)
- **Contacts**: Contacts with calendar, scheduling or free/busy links save, and cleared fields are cleared on the server
- **Contacts**: vCard import no longer sends fields Stalwart rejects and writes addresses in the RFC 9553 form
- **Contacts**: Deleting an address book that still holds contacts works
- **Files**: Every file is listed, even when the account has more than `maxObjectsInGet` (#1069)
- **Files**: Copying a folder copies its contents, and changes inside a shared drive go to the drive's account
- **Files**: An upload or new folder whose name is taken becomes "name (2)" instead of failing
- **Files**: Sharing works on Stalwart versions before 0.16.6
- **Files**: Names Stalwart refuses are caught before sending, uploads store an accepted variant, and Office files keep their MIME type on Stalwart 0.16.6 and later
- **Account**: You stay signed in after changing your password in settings
- **Account**: Users who are not admins see their name, and changing the password or turning TOTP off asks for the current code
- **Auth**: OAuth endpoints on the configured issuer's own host are accepted when they resolve to a private address, so split-DNS setups no longer need `OAUTH_ALLOW_PRIVATE_ENDPOINTS` (#1028)
- **Auth**: Linking the mobile app re-authenticates against the account's own identity provider when OAuth is configured per server
- **Push**: Push subscriptions are renewed before Stalwart's 7-day expiry, so a tab or app left open for over a week keeps getting notifications
- **Sharing**: Principals are listed in directories with more than 500 users
- **Lite**: The login page hides the server field once `config.json` sets `jmapServerUrl` (#1087)
- **Plugins**: The plugin sandbox follows the app's "Automatic" language (#976, thanks @bartfaizoli76)
- **UI**: The global error page loads the app's styles

## 1.11.0-beta.3 (2026-09-23) - Pre-release

General test release of everything planned for 1.11.0 so far. Not recommended for production; the `latest` Docker tag stays on 1.10.0.

### Added

- Attendees can answer a single occurrence of a recurring event (#1086).
- Optional inbox-only push notifications (#983, thanks [@guisea](https://github.com/guisea)).
- OpenID Connect login in the Bulwark Lite bundle for Stalwart.
- Bulwark Lite as a container image (#1081).

### Changed

- The message list loads attachment chips lazily, so large folders open faster (#1089).
- Mail search sends search terms exactly as typed, without adding a prefix wildcard. This also applies in tag views.
- Scheduled send is limited to 7 days, the most Stalwart accepts.

### Fixed

- "All folders" search includes shared accounts (#1082).
- A search inside a tag view narrows the tag instead of replacing it.
- Leaving an account drops a search folder scope that belongs to it (#1084, thanks [@rotterp](https://github.com/rotterp)).
- In unified views, threads belong to the account that owns them (#1012, thanks [@lucamzanon](https://github.com/lucamzanon)).
- A failed move between accounts no longer loses the message.
- "Mark all as read" marks every unread message and reports spam moves the server refuses.
- Send and search report failed JMAP calls instead of claiming success.
- Attachments over the server's size limits are refused before upload.
- Sending with an identity adds its Bcc addresses.
- Tag and tab counters no longer download every matching id.
- Mail filters keep running while the auto-reply is on, keep flags and folder targets when mail is moved, and no longer pull spam out of Junk.
- A warning appears before you save an auto-reply that Stalwart would refuse as too long.
- Edits to a single occurrence stay on that occurrence and keep its details.
- Calendar ranges are queried in the right time zone and past the server limits.
- If the server refuses an event's invitations, you are offered to save the event anyway.
- The calendar subscription dialog no longer promises CalDAV URLs.
- Contacts with calendar links or cleared fields save correctly.
- Files lists every file, even when the account has more than `maxObjectsInGet` (#1069).
- Files can copy whole folders and write to shared drives, shares files on Stalwart versions before 0.16.6, and handles file names and types Stalwart refuses.
- You stay signed in after changing your password in settings.
- Users who are not admins see their name and can change a TOTP password.
- Push subscriptions are renewed before Stalwart's 7-day expiry.
- Sharing lists principals in directories with more than 500 users.
- The plugin sandbox follows the app's "Automatic" language (#976, thanks [@bartfaizoli76](https://github.com/bartfaizoli76)).
- The global error page loads the app's styles.

## 1.11.0-beta.2 (2026-09-21) - Pre-release

Second test release for **Bulwark Lite**. Not recommended for production; the `latest` Docker tag stays on 1.10.0.

### Added

- Toasts for mail actions that had no feedback, plus an "email sent" toast after immediate sends.
- Deep links resolve to the local instance.

### Fixed

- A staged attachment is kept until its upload finishes.
- Toasts show again.

## 1.11.0-beta.1 (2026-09-19) - Pre-release

Test release for **Bulwark Lite**, the static build of the webmail. Not recommended for production; the `latest` Docker tag stays on 1.10.0.

### Added

- **Bulwark Lite static export**: `npm run build:lite` produces a server-less build that talks to the JMAP server directly from the browser. The release ships `bulwark-lite-<version>.zip` for any static web host.
- **Bulwark Lite for Stalwart Applications**: `bulwark-lite-stalwart.zip` is a Stalwart `Application` bundle that picks up its mount prefix at runtime.
- **"Flat fields" theme**.

### Changed

- Icon set migrated from Lucide to Tabler Icons.

### Fixed

- Hardened Bulwark Lite login, deep-link replay and settings gating.

## 1.10.0 (2026-09-17)

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@windsource](https://github.com/windsource)

**Monthly**

- [@jsaathof](https://github.com/jsaathof)
- [@berkersal](https://github.com/berkersal)
- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

This release fixes six vulnerabilities reported by Jan Kahmen (turingpoint). Please update.

- **Mail**: HTML mail could run script in the webmail origin. `cid:` references were rewritten to `blob:` URLs that kept the sender's `Content-Type`, and the reverse proxy skipped every security header — CSP included — on app paths whose last segment contains a dot, although the signed-in mail, calendar, contacts and files routes render there. Blob URLs are now retyped as inert, link clicks from the message frame are gated by scheme, and the proxy only skips headers for an explicit static-asset allowlist (GHSA-xvjh-v9c6-qcvc, thanks @kah-ja)
- **Auth**: `POST /api/auth/session` and `POST /api/auth/stalwart-context` minted identity cookies without checking the supplied credentials against the JMAP server, so anyone could obtain a cookie for an arbitrary username and read that user's server-side settings. Credentials are now verified upstream before a cookie is issued: Basic credentials are bound to the account they authenticate, Bearer tokens to the session's username and identity. Deployments whose webmail container cannot reach the JMAP server no longer receive identity cookies, so cross-device settings sync stops working there (GHSA-wxcm-j4jc-9fxq, thanks @kah-ja)
- **Plugins**: The `/plugin-sandbox` runtime trusted whichever window posted the first message, so a foreign site could `window.open()` it, post its own `init`, and run code under the route's `unsafe-eval` CSP in the app origin — with or without plugins enabled. The sandbox now only accepts its framing window, and the proxy refuses to serve the route outside an iframe or when plugins are disabled (GHSA-96cx-gx36-3g79, thanks @kah-ja)
- **Auth**: Encrypted payloads now carry a purpose, so a WOPI editor access token can no longer be presented as a `jmap_stalwart_ctx` session cookie (GHSA-cqqx-mjcf-mh55, thanks @kah-ja)
- **Auth**: Reject cross-site requests to `/api/auth/*`. A malicious page could `POST` the victim's browser into an attacker-controlled account (session fixation) (GHSA-qvr9-m8cq-7wvg, thanks @kah-ja)
- **Mail**: Strip CR/LF and other control characters from the header values of generated read receipts. A crafted, RFC 2047-encoded subject could inject additional headers into the receipt (GHSA-w38p-hpqv-g89c, thanks @kah-ja)
- **Auth / Branding**: Pin the resolved IP at connect time for stored custom JMAP endpoints and branding URLs too, closing the DNS-rebinding gap left after GHSA-24w9-8r42-8jwm

### Features

- **Search**: Global search across mail, contacts, calendar and files — query parser, ranking and cross-account providers, a search palette, and a search tab in the Pro shell with avatars, tinted icons and structured previews (#641); hits open through the owning login on every surface (#847)
- **Files**: Office document editing through WOPI — Collabora Online, OnlyOffice and EuroOffice (#425); the demo Files drive ships office document fixtures and a word-processor icon
- **Calendar**: Freely scrolling month, week and day views (#759), infinite scroll in the agenda view, and a setting to turn free scrolling off
- **Calendar**: Recurring occurrences use Stalwart's synthetic ids (#140)
- **Calendar**: Attendee free/busy via `Principal/getAvailability`
- **Calendar**: Invitations and updates surface from `CalendarEventNotification`, and invitations are organized as the default `ParticipantIdentity`
- **Mail**: Per-message HTML / plain-text toggle (#1022)
- **Mail**: Share mail folders with other users via `mail:share`; share notifications appear as toasts
- **Mail**: Search hits are highlighted with `SearchSnippet/get`
- **Mail**: Pushes are resolved with `Email/changes` and `Mailbox/changes` deltas instead of refetching the list
- **Mail**: Attachments show on list rows and open from there (#947, thanks @shukiv)
- **Mail**: Filter advanced search by message size
- **Mail**: Deleting a non-empty folder offers to delete its messages along with it
- **Mail**: "Clear search when switching folders" setting (#852, thanks @shukiv)
- **Mail**: Default sidebar apps for all users (#931)
- **Send**: Request delivery status notifications and REQUIRETLS when sending
- **Reply**: Choose exact-address or same-domain matching for replying from the address a message was received at (#1000)
- **Composer**: Sticky formatting toolbar, font-size picker and background colour (#987, thanks @ibayue)
- **Contacts**: Sort contacts by last name (#963)
- **Contacts**: Set an address book as default (#924)
- **Mobile**: Search-first header replacing the second toolbar row, with the query clearable from the header (#945, thanks @shukiv)
- **PWA**: The installed app icon shows the unread count via the Badging API (#934, thanks @dev-hive-kazniisa)
- **Auth**: `prompt=select_account` is sent to the identity provider when adding another account (#979, thanks @Almost-Senseless-Coder)
- **Admin**: Server-side switch for the Stalwart JMAP passthrough (#904)
- **Plugins**: `ui.openDialog` and a `plugin-dialog` slot for large, clickable custom UI (#975, thanks @bartfaizoli76)
- **Plugins**: `attachment-actions` and `composer-attachment-source` slots (#974, thanks @bartfaizoli76)
- **Plugins**: OAuth callback handler, extended contacts and address-book API (#925, thanks @ponchofiesta)
- **Accessibility**: Better labelling of the email list for screen readers (#1008, thanks @Almost-Senseless-Coder)
- **i18n**: Norwegian Bokmål (#829, thanks @larstobi)
- **i18n**: Traditional Chinese (Taiwan) (#932, thanks @kchuang1015)
- **CI**: The test suite runs on every push and pull request (#647)
- **Dev**: FileNode and blob round-trip in the mock JMAP server, and WOPI on the same-origin dev server

### Changes

- **Docs**: Installer section removed from the README and formatting cleaned up
- **Security policy**: New vulnerability report email address

### Fixes

- **Filters**: Render the "Keep" action as `fileinto "INBOX"` (#1027)
- **Mail**: List tagged mail from every account in the tag view, not just the selected folder's account (#1038)
- **Mail**: Dragging a message out of the list could hang the tab when generated `.eml` file names collided (#1039)
- **Mail**: Preserve label filtering during mailbox refreshes (#1017, thanks @ctaoist)
- **Mail**: Hide body-embedded `cid:` parts declared as `application/octet-stream` from the attachment list (#1005, thanks @dealerweb)
- **Mail**: Stop stretching images that carry their own max-width (#1034, thanks @shukiv), and let sender tables keep theirs (#790)
- **Mail**: Refetch the body when JMAP truncates the displayed part instead of rendering a blank message (#928, thanks @hildebrandttk)
- **Mail**: Auto-detect text direction in the read, print, plain-text, thread and `.eml` preview views (#663, thanks @shukiv)
- **Mail**: Open search hits from shared folders in the right account (#923)
- **Mail**: Collapse search hits for the same server object reached through several logins (#641)
- **Mail**: Guard quick search against stale responses (#872, thanks @vj1235432)
- **Mail**: Only show the unified mailbox section when it can be populated (#843), and stop it missing accounts that had not connected yet (#959, thanks @hildebrandttk)
- **Mail**: Surface `Email/set` failures on delete and move (#956)
- **Mail**: Report a missing archive mailbox instead of failing silently (#578), and archive shared-inbox mail into the owner's archive (#889)
- **Mail**: Mark as spam from the viewer after the message left the list (#695)
- **Mail**: Subscribe newly created mailboxes (#951)
- **Mail**: Sort folders in the role assignment dropdown (#984)
- **Mail**: Add the missing "Scheduled" folder role label (#495)
- **Mail**: Wire the `x` shortcut to thread expansion (#683)
- **Mail**: Keep the reading-mode toggle mounted so toolbar buttons stop jumping (#964)
- **Mail**: Stop the batch toolbar hiding the message you just selected (#948, thanks @shukiv), keep rows in place when it opens, and drop the duplicate selection checkbox
- **Mail**: Align the unread dot with the first line (#715, thanks @lucletoffe) and centre the sender avatar against the row (#953, thanks @shukiv)
- **Mail**: Use Simplified Chinese for the selected-messages label (#786)
- **Send**: Send from the address a message was delivered to (#991, thanks @rotterp)
- **Send**: Set the answered flag when a reply goes out with a send delay (#985)
- **Composer**: Upload attachments through the composing identity's account (#943)
- **Composer**: Pro compose tabs default their From to the open mailbox (#990, thanks @rotterp)
- **Calendar**: Jump to the day picked in the mini calendar (#1037, thanks @dealerweb)
- **Calendar**: Wait for the JMAP client before loading the account principal, and recognise a refused principal read by its JMAP error type (#1036, thanks @dealerweb)
- **Calendar**: Dedupe participants, resolve contact names across alias domains, and show the organizer's status (#986, thanks @ibayue)
- **Calendar**: Linkify URLs in the event description (#968, thanks @lucletoffe)
- **Calendar**: RSVP controls (#967, thanks @wrycu)
- **Calendar**: Normalize task progress states (#994, thanks @mulatta) and omit `progressUpdated` from the task completion payload (#958, thanks @sanitz)
- **Calendar**: Preserve task alarms that the edit dialog does not show (#504)
- **Calendar**: Report calendar clear failures instead of counting zero (#434)
- **Calendar**: Make the iCal subscription size limit configurable and show the real error (#692)
- **Calendar**: Paginate the event fetch on import so UID deduplication sees all existing events (#113)
- **Contacts**: Strip the local-account prefix from address-book ids on contact update (#1043)
- **Contacts**: Set `name.full` on all write paths so vCards carry the mandatory `FN` (#430)
- **Contacts**: Create new contacts in the selected address book (#940, thanks @ponchofiesta)
- **Accounts**: Detect HTTP/2 from the initial navigation timing so accounts are not capped at five (#1003, thanks @lucamzanon)
- **Auth**: Reject wrong passwords server-side so the browser never shows its Basic Auth dialog (#969)
- **Auth**: Stop retrying token refreshes that fail permanently (#972)
- **Auth**: Normalize the OAuth discovery base so a session `JMAP_SERVER_URL` refreshes (#971, thanks @thejdubb02)
- **Auth**: Use the selected server's issuer for SSO discovery (#952)
- **Auth**: Retry the JMAP session fetch when a redirect drops the auth header (#892)
- **Auth**: Drop `max_age=0` from OIDC re-authentication requests (#938)
- **Auth**: Require a session for the translate API (#903)
- **Mobile**: Keep the actions panel below the status bar and pad attachment preview overlays for the iOS PWA safe area (#936)
- **Mobile**: Render plain-text-only mail as text in the thread view (#489)
- **Mobile**: Stop the More menu flashing open when a message is opened
- **Mobile**: Dismiss the search panel once a search runs, open the folder drawer from the right in RTL (#944, thanks @shukiv), and keep the account switcher header on screen
- **PWA**: Smaller margin for the app icons (#883, thanks @ponchofiesta)
- **PWA**: Focus the client before navigating on notification click (#914, thanks @bitfactory-dk)
- **Push**: Resolve push previews for shared and group mailboxes (#839)
- **Plugins**: Allow sandbox chunk loading with CORS (#922, thanks @mulatta)
- **Plugins**: Fail fast when the plugin storage database is blocked (#840)
- **Plugins**: Refill missing managed bundles from the server (#636)
- **Plugins**: Translations for plugins installed from the marketplace (#939, thanks @paulhenry46)
- **Settings**: Index newer settings and the flat calendar toggles in the settings search
- **Settings**: Invalidate the persisted update status after an upgrade
- **UI**: Readable native `<select>` option lists in dark themes (#999)
- **i18n**: German update (#1031, thanks @GyroGearl00se), "Forward as attachment" in more languages (#1016, thanks @dulinux), toolbar keys for nb and zh-TW (thanks @ibayue), and managed sidebar-app keys for zh-TW
- **i18n**: Preserve locale cookie precedence and normalize Chinese proxy locale detection (thanks @kchuang1015); keep `basePath` when normalizing a Chinese `Accept-Language`

## 1.9.2 (2026-08-26)

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- [@elsbrock](https://github.com/elsbrock)
- [@getpankajyadav](https://github.com/getpankajyadav)

**Monthly**

- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Security

- **Calendar / Auth**: Pin the resolved IP address at socket-connect time when fetching caller-supplied URLs (iCalendar subscriptions, JMAP login and TOTP token-exchange servers). The public-host check used to run before `fetch()` opened its socket, so an attacker who controlled DNS for a hostname could rebind it to loopback, RFC-1918 or cloud-metadata addresses between the check and the connect and read up to 10 MB of the internal response through the unauthenticated `/api/fetch-ical` endpoint. Redirect targets are now validated the same way (GHSA-24w9-8r42-8jwm, thanks @Tike00)

### Features

- **Push**: Re-sync existing push registrations in the background on app start, so registrations created before the delivery filter existed — or whose Junk mailbox id went stale — get repaired without re-enabling notifications

### Fixes

- **Push**: Stop sending notifications for spam — the push subscription now carries a JMAP `emailPush` delivery filter that excludes `$junk` and the Junk mailbox (needs a server advertising the `emailPush` capability, e.g. Stalwart ≥ 0.16.16; older servers keep the previous behaviour)

## 1.9.1 (2026-08-26)

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- [@elsbrock](https://github.com/elsbrock)
- [@getpankajyadav](https://github.com/getpankajyadav)

**Monthly**

- [@NABarnes](https://github.com/NABarnes)
- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Fixes

- **Navigation**: Forward every request header through the proxy — Next 16.3's RSC header check rejected the stripped router headers and sent navigations into a 307 redirect loop (#919)
- **Calendar**: Stop emitting `RSCALE=GREGORIAN;SKIP=OMIT` on plain Gregorian recurrence rules — DAVx5 rejected them as invalid and Android sync broke (#805, thanks @hildebrandttk)

## 1.9.0 (2026-08-25)

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- Anonymous
- [@elsbrock](https://github.com/elsbrock)
- [@getpankajyadav](https://github.com/getpankajyadav)

**Monthly**

- [@felixzieger](https://github.com/felixzieger)
- [@pr0ton11](https://github.com/pr0ton11)
- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)
- [@HiltMundell](https://github.com/HiltMundell)

### Features

- **Mail**: Fullscreen email view in the standard interface
- **Mail**: Drag a mail onto a new browser tab to open it fullscreen
- **Mail**: Configurable message-list ordering (#718)
- **Mail**: Search suggestions with recent searches and contact autocomplete (#845)
- **Mail**: Render plain-text emails in the app font by default, with a monospace option (#830)
- **Mail**: Pull-to-refresh indicator while dragging the list down (#826)
- **Mail**: Redesigned unread favicon badge — a compact keyline badge
- **Mobile**: Swipe message rows left or right for quick actions — archive, delete, toggle read, toggle star, or spam, configurable per direction, RTL-aware
- **Pro**: Reworked split-screen shell with per-pane tab strips, drag & drop between panes, and pane-scoped overlays
- **Pro**: Folder tabs via drag & drop
- **Pro**: The address bar follows the focused tab, and deep links are delivered live to already-mounted surfaces
- **Composer**: Real byte progress for attachment uploads, stock and plugin-offloaded; cancel now aborts the transfer itself
- **Calendar**: Moving an event's start moves the end with it, keeping the event's length
- **Contacts**: Trusted Senders address book enabled by default on contacts-capable accounts
- **Settings**: Custom time zone setting that overrides browser detection (#755)
- **Login**: Server dropdown on the OAuth-only login screen (#799)
- **Push**: New-mail notifications grouped per account with a "+N more messages" line instead of one notification per message
- **Push**: Per-device revoke for push subscriptions (#841)
- **Admin**: Configurable Stalwart admin access to the dashboard (#870)
- **Admin**: Push relay picked from an admin-defined list instead of a free URL field
- **Branding**: OpenGraph/Twitter link previews with a generated card image
- **Performance**: Halved time-to-mail-list — lazy locale catalogs, code-split viewer and composer, shorter auth waterfall, boot snapshot
- **i18n**: Mongolian translation
- **Plugins**: `jmap.uploadBlob`
- **Plugins**: `onBeforeComposeOpenToReply` and sibling hooks let a plugin edit an email before it populates the composer for reply or forward
- **Plugins**: `getPublicKeyFromWKD`
- **Plugins**: Privileged plugins can fetch a byte range of a blob
- **Plugins**: `progressFileId` on `api.http.post` so an offloaded upload reports byte progress to the composer chip
- **Plugins**: `isActive` on `AccountResponse`
- **Plugins**: Label settings and label reordering exposed to extensions
- **Plugins**: JMAP keyword helpers and gateway keywords exposed to extensions
- **Plugins**: Mailbox refresh hook
- **Dev**: `AddressBook/set` in the dev mock JMAP server

### Changes

- **Plugins**: The PRF `getOrCreate` flow is split into separate get and create steps for better authenticator compatibility (#851)
- **Dependencies**: Next 16.3.3, pdfjs-dist 6.2.108, DOMPurify 3.4.14 (npm audit)

### Fixes

- **Send**: Route scheduled sends to the account that owns the submission — mail scheduled from a shared address can now be listed, cancelled, and rescheduled instead of going out silently (#874)
- **Send**: Split recipient lists whose angle brackets never close without dropping recipients
- **Send**: `generateMessageId` crashed on insecure origins (`crypto.randomUUID` undefined), failing the send after the draft save
- **Composer**: Keep attachments when re-opening a draft, also in the Pro draft tab, and destroy old draft versions only after a successful create or send (#849)
- **Composer**: Keep the signature in saved drafts and embed it into re-opened drafts (#848)
- **Composer**: Double-click unlocks the embedded signature for editing
- **Composer**: Keep already written text when applying a template (#540)
- **Composer**: Preselect the shared folder's identity for new messages
- **Composer**: Namespace all accounts consistently in the Pro composer identity list
- **Composer**: Opening a `mailto:` link runs the unsaved-draft dialog instead of replacing the draft outright
- **Composer**: Keep the fresh-compose tab title clear of the selected email subject
- **Composer**: Clear the viewer when sending destroys the displayed draft
- **Reply**: Honour an external Reply-To even on a self-sent message
- **Mail**: Flip `$junk`/`$notjunk` keywords on spam and not-spam (#850)
- **Mail**: Remove keywords with `null` rather than `false` in `Email/set`, per RFC 8620
- **Mail**: Escape the JSON Pointer in keyword patches so nested tags like `work/clients` patch the right keyword
- **Mail**: Route keyword writes — tags, pins, flags — to the selected shared account so they persist
- **Mail**: Route shared-folder management to the owner account, scoped to one server
- **Mail**: Open the right conversations in a shared mailbox (#814)
- **Mail**: Route multi-account email lookups and invitation parsing by source account (#847), and parse invitations in directly viewed shared folders against the folder owner (#867)
- **Mail**: Folders containing a system folder name no longer disappear from the sidebar (#771)
- **Mail**: Folder drag & drop can move folders into other parents (#855)
- **Mail**: Keep the folder tree when a refresh burst hits `maxConcurrentRequests` (#780)
- **Mail**: Stop All-Mail and cross-account views emptying on delete, star, or mark-read (#791)
- **Mail**: Keep just-read or unstarred mail in the open Unread/Starred view
- **Mail**: Search folder filter defaults to all folders and persists (#788)
- **Mail**: Fixed-width read/unread toolbar button so buttons don't jump when a message opens (#864)
- **Mail**: Transparent hover-action background on tagged rows
- **Mail**: Enforce the external media preference on plugin-rendered bodies (#797)
- **Mail**: Apply the `data:` URI allowlist to media tags and `srcset` candidates too
- **Mail**: Make label reordering atomic
- **Mail**: Pass PDF bytes to pdf.js instead of fetching the `blob:` URL that CSP `connect-src` blocks (#871)
- **Mail**: Include email templates in cross-device settings sync (#825)
- **Mail**: Toast store crashed on insecure origins, breaking every post-action acknowledgement
- **Mobile**: Reach the tag and move submenus in the more-actions menu (#779)
- **Mobile**: iOS Safari no longer zooms the viewport on every input focus (#838)
- **Calendar**: Click and double-click create events at the clicked slot instead of near the current time
- **Calendar**: Save and Cancel are available when an event is created, and the toolbar no longer overflows in edit mode
- **Calendar**: Edit a single recurring occurrence via a one-shot override patch
- **Calendar**: Hide tasks-only calendars from the event calendar
- **Calendar**: Exclude subscription and read-only calendars from event creation (#762)
- **Calendar**: Rights-first event editability, including alias organizers
- **Calendar**: Pin `supported-calendar-component-set` on created calendars (#760)
- **Calendar**: Gate first-touch calendar and contacts requests to stop duplicate default calendars (#907)
- **Calendar/Contacts**: Namespace all accounts consistently on switch, so multi-account address-book aggregation and calendar selection survive an account switch
- **Contacts**: Import vCard dates as RFC 9553 PartialDate and map common X- extensions (#224)
- **Files**: Decode percent-encoded FileNode names from WebDAV-created nodes (#869)
- **Files**: Reset the account-scoped Files drive on every account switch
- **Accounts**: Refresh the account display name from the Stalwart principal on login, restore, and switch (#900)
- **Auth**: Reuse the cached access token on session restore (#552)
- **Auth**: Refresh TOTP-minted tokens with the default client id when no OAuth client is configured (#873)
- **Auth**: Store the session cookie for relative JMAP server URLs
- **Security**: Close IPv6 transition-address and redirect bypasses in the endpoint guard
- **Security**: Add embedded custom app origins to CSP `frame-src` (#787)
- **Security**: Per-account isolation for encryption at rest
- **JMAP**: Cap live SSE streams per tab and keep exactly one stream per client, so many logins can't starve JMAP requests (#702)
- **JMAP**: Check the specific capability a request declares (`principals:owner`), not a broader one
- **JMAP**: Resolve relative session URLs without corrupting URI templates
- **Settings**: Merge per-account maps on server load, fixing the compose identity switch
- **Settings**: Leaving the Pro interface returns to the surface in use and keeps the settings scroll position
- **UI**: Position portalled popovers before first paint to stop the layout flash on open
- **Push**: Recreate the push subscription on re-register (#841)
- **i18n**: Key parity across all 24 locales, Catalan and Mongolian registered in the client provider, and scoped translation hooks instead of relative namespace paths
- **Docs**: Lengthen the example `SESSION_SECRET` so it meets the minimum length

## 1.8.1 (2026-08-07)

A GitHub Actions incident left the 1.8.0 release build queued indefinitely, so no Docker image was ever published for that tag. 1.8.1 re-runs the release with the same code, plus one plugin slot that merged in the meantime.

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@getpankajyadav](https://github.com/getpankajyadav)
- [@Beckid](https://github.com/Beckid)
- [@schnz](https://github.com/schnz)
- [@BryanBerger98](https://github.com/BryanBerger98)

**Monthly**

- [@zeddD1abl0](https://github.com/zeddD1abl0)
- [@fpauser](https://github.com/fpauser)
- [@proxforge](https://github.com/proxforge)
- [@spss20](https://github.com/spss20)
- [@elgringoYan](https://github.com/elgringoYan)
- [@pauladams8](https://github.com/pauladams8)
- [@djpriest](https://github.com/djpriest)
- [@umakers](https://github.com/umakers)
- [@zplizzi](https://github.com/zplizzi)
- [@jeremiah](https://github.com/jeremiah)
- [@Theoretisch1337](https://github.com/Theoretisch1337)
- [@svandive](https://github.com/svandive)

### Features

- **Mail**: Nest tags in a tree by picking a parent when you create one
- **Mail**: Per-tag visibility — always, only when unread, or always hidden
- **Mail**: Assign and clear several tags at once, with a reworked tag display
- **Mail**: Recover tags from the server by scanning mail for JMAP keywords no local tag explains (#658)
- **Mail**: "Forward as attachment" in the viewer and the message-list context menu
- **Mail**: Refresh button in the mail-list toolbar
- **Composer**: Confirm sending without a subject instead of blocking the send, with "Don't ask again" (#684)
- **Contacts**: Contact cards for organizations (#701)
- **Security**: Manage S/MIME and PGP public keys and configure Stalwart encryption at rest from account security settings
- **Notifications**: Background notification onboarding, sequenced after the PWA install prompt
- **Navigation**: Deep links for mail, calendar, contacts, files, and settings, with screen-reader improvements
- **Settings**: Always show the Unified Mailbox switch in Layout settings
- **i18n**: Catalan translation
- **i18n**: Localized editor toolbar across every locale
- **Plugins**: Contact API — `contact.get`, `contact.create`, `contact.update`, `contact.search`
- **Plugins**: `contact-cryptokeys` UI slot, behind the `ui:contact-cryptokeys` permission, so a plugin can render a contact's crypto keys in place of the built-in list
- **Plugins**: `user.getAccounts` and `user.getIdentities`
- **Plugins**: `user.logout` method and logout hook
- **Plugins**: Crypto API — public-key management and encryption-at-rest control on the privileged tier
- **Plugins**: `onBeforeBlobUpload` can offload an attachment to external storage
- **Plugins**: Binary `Blob`/`File` bodies for `api.http.post`
- **Plugins**: `upfiles.get` moved behind `email:blob-read`, off the privileged tier
- **Dev**: Mock JMAP defaults now include nested tags

### Changes

- **Mail**: The "Reset to defaults" button is gone from tag settings — one stray click wiped a carefully built tag list, with no confirmation and no undo

### Fixes

- **Send**: Send through the identity's own account client so DKIM matches the From domain (#461)
- **Send**: Split `Name <addr>` recipients into the JMAP `name` and `email` fields (#672)
- **Send**: Time out stalled JMAP requests so a send can't hang forever (#702)
- **Mail**: Keep inline images when replying to `application/octet-stream` cid parts (#543)
- **Mail**: Reply on your own thread message no longer re-addresses the original recipients (#703)
- **Mail**: Empty folder no longer stops after 500 emails (#711)
- **Mail**: Move messages across accounts from the "Move to" context menu, preserving read state and deferring source removal to Stalwart
- **Mail**: Stop resurrecting deleted rows in the mailbox refresh merge
- **Mail**: Keep the `message/rfc822` attachment visible after inline unwrapping
- **Mail**: Strip sender and recipient names from forward-as-attachment filenames
- **Mail**: Open `mailto:` links in the built-in composer
- **Mail**: Spell out the full tag path in drag-and-drop toasts, so `Personal/Receipts` and `Work/Receipts` no longer read as the same tag
- **Mail**: Act on current email state in the context menu's mark-as-read instead of a stale copy
- **Mail**: Match the selected-row tint between dark and light mode
- **Mail**: Restore lost animations after the Tailwind config move
- **Drafts**: Restore the sender identity when reopening a draft
- **Calendar**: Stop re-adding the organizer to the attendee list on every save (#731)
- **Calendar**: Stop re-probing shared accounts that have no calendar access
- **Calendar**: Route the parse dump through the debug logger
- **Contacts**: Stop minting duplicate "Trusted Senders" address books (#730)
- **Contacts**: Hide Contacts and Calendars when the account lacks the JMAP capability
- **Contacts**: Require an explicit shared-account fallback for contacts and calendars
- **Files**: Show the modification date instead of the creation date (#700)
- **PWA**: Honor the configured theme color in the desktop title bar and keep it in step with the active theme (#671)
- **Accounts**: Reconcile the stale persisted account chip after an impersonation handoff
- **Auth**: Only request a credential cookie when the server has a `SESSION_SECRET`
- **JMAP**: Split requests to stay inside the server's advertised limits — `maxCallsInRequest`, `maxObjectsInGet`/`InSet`, `maxSizeRequest`, and concurrency
- **JMAP**: Treat an aborted SSE connect as a close, not a failure
- **JMAP**: Surface the underlying network error cause in passthrough failures
- **Settings**: Avoid leaving `TZ="undefined"` when restoring an unset timezone
- **Plugins**: Stop a privileged plugin from reading another privileged plugin's PRF secret
- **Plugins**: Correct the method names for message errors and `crypto.getPublicKeys`
- **i18n**: Restore key parity across locales and the English `send_timeout` string
- **Docs**: Document the remaining env vars in the env templates, and correct the facts and headings in README and FEATURES

## 1.8.0 (2026-08-06)

Superseded by 1.8.1. The release build never produced a Docker image — use 1.8.1 instead. The full notes live under 1.8.1 above.

## 1.7.8 (2026-07-22)

### Features

- **Unified Mailbox**: Account-bounded Unified Mailbox with opt-in cross-account aggregation (#509)
- **Unified Mailbox**: Search in the unified views
- **Unified Mailbox**: Live unified/All-Mail counters for shared and group accounts
- **Mail**: Message-list category tabs
- **Mail**: Drag-and-drop reorder for all folders
- **Mail**: Collapse quoted reply text behind a "..." toggle (#480)
- **Mail**: Bulk Not-Spam action in the junk selection toolbar
- **Mail**: Unread count badge on the favicon
- **Mail**: Message spacing setting (auto/always/edge-to-edge)
- **Mail**: Open external links in a new tab (safely)
- **Mail**: Strip external `url()`/`@import` from `<style>` blocks in the sanitizer (#457)
- **Composer**: Text color picker in the composer toolbar
- **Composer**: Contact groups as single expandable recipient chips
- **Composer**: Drag-to-reorder To/Cc/Bcc recipient chips (#593)
- **Composer**: Auto-detect paragraph text direction by default
- **Templates**: HTML template support
- **Vacation**: HTML body support in the vacation responder
- **Send**: 'Send now' action on the send-delay toast
- **Accounts**: Remove a specific account from the switcher
- **Settings**: "Refresh cached data" recovery action
- **i18n**: Full Arabic (ar) translation with RTL support
- **Login**: `LOGIN_SHOW_TOTP` and `LOGIN_SHOW_VERSION` config flags (#520)
- **Docker**: `NEXT_PUBLIC_LOCALE_PREFIX` build argument
- **Plugins**: `ui.rerenderFetchedEmails` method (#668)
- **Plugins**: `onEmailsFetched` and `onSearchResults` hooks and `getSomeEmails` JMAP method
- **Plugins**: `onRecipientChipsChange` hook
- **Plugins**: `webauthn.getOrCreate` API method
- **Plugins**: Download files generated by a plugin (with `ui:download-file` consent permission)
- **Plugins**: Submit mail without moving to a mailbox and import-to-mailbox APIs

### Fixes

- **Mail**: Render the email body on DOM parse instead of iframe load (#635)
- **Mail**: Keep sidebar tag counts in step with read/unread changes
- **Mail**: Enable thread expansion in the focused list
- **Mail**: Show the quote bar in email replies
- **Mail**: Honor part-type fallback when quoting replies (#649)
- **Mail**: Detect typing inside the quoted-HTML shadow island (#654)
- **Mail**: Keep `target`/`rel` on links in plain-text message bodies and open signature links in a new tab
- **Accounts**: Eliminate the full-screen flash when switching accounts (including cached accounts)
- **Accounts**: Recognize canonicalized login usernames in the account-switch guard
- **Auth**: Guard account switch against slot→token desync and basic-auth identity mismatches
- **Auth**: End refresh loops on sign-out and back off failed retries
- **OAuth**: Harden OIDC discovery (timeout, retry, serve-stale)
- **JMAP**: Preserve POST across redirects in the Stalwart JMAP passthrough (#627)
- **JMAP**: File the post-send message with a full `mailboxIds` replacement
- **JMAP**: Generate the Message-ID client-side using the sender's domain
- **Identity**: Sync the default sender identity per account (#507)
- **Attachments**: Download/view attachments on cross-account All-Mail messages
- **Shared folders**: Route batch actions to the owner account
- **Templates**: Insert a mail template at the caret in replies instead of prepending (#539)
- **Templates**: Keep the signature when inserting a template (#621)
- **Templates**: Hide template buttons when templates are disabled
- **Calendar**: Honor "Show time in month view" on mobile instead of forcing dots (#666)
- **Calendar**: Classify self-organized imported events as editable
- **Contacts**: Assign a UID to contact cards on creation (#644)
- **Spam**: Stop HELO `spf=none` from downgrading a MAIL FROM `spf=pass` (#650)
- **Drafts**: Label the close-dialog draft button with the generic Save
- **RTL**: Flip JS-positioned popovers and anchor floating menus with logical start/end
- **RTL**: Isolate Latin address text from RTL bidi reordering and force LTR identity options
- **i18n**: Register Arabic messages in the client IntlProvider
- **i18n**: Fix the Hebrew Drafts folder label
- **i18n**: Add missing translation keys across 22 locales
- **Deps**: Bump `dompurify` to 3.4.12 and `next-intl` to 4.13.3

## 1.7.7 (2026-07-09)

### Features

- **Plugins**: `ui.rerenderEmail` API and restyled read-receipt banner
- **Plugins**: New hooks — `onBeforeBlobUpload`, `onBeforeDraftAutoSave`, `onBeforeEditDraft` (#586)
- **Plugins**: `ui.prompt` dialog and first-class settings-section tabs
- **Calendar**: Jalali (Persian/Shamsi) calendar support with Saturday as week start (#490)
- **i18n**: Hebrew locale with full RTL support
- **i18n**: Slovak translation
- **i18n**: User-selectable regional date format
- **Contacts**: Enable trusted-senders address book sync by default when contacts are available
- **Mail**: Pin emails to the top of the folder list
- **Mail**: Setting to disable the tag-color row tint in the message list
- **Mail**: Click the sender avatar to select a message/thread (Thunderbird-style)
- **Accounts**: Pin the default account on top and drag-to-reorder the account switcher
- **Composer**: Recipient autocomplete from Sent, with on-demand server search
- **Composer**: Preselect the identity of the active mailbox for new messages
- **Email**: Send a quick reply with Ctrl/Cmd+Enter
- **Headers**: Parse Stalwart spam headers
- **Login**: Configurable logo size and hideable heading/subtitle
- **PWA**: Apple Touch icons for the iOS home screen

### Fixes

- **Mail**: Hide Files when the account lacks the filenode capability (#563)
- **Mail**: Keep advanced search filters applied when switching folders (#553)
- **Mail**: Keep the email list scrollable when the bottom reading pane is enabled with no conversation selected
- **Mail**: Route keyword writes to the email's own account in unified view
- **Mail**: Render emails that set `height:100%` on a wrapper element
- **Mail**: Hide images that fail to load
- **Mail**: Storage quota not shown with Stalwart (#577)
- **Spam**: Hide the spam action in Sent, Drafts and Scheduled
- **Spam**: Fix stale folder counters and open message after spam actions
- **Composer**: Wait for in-flight attachment uploads before sending
- **Composer**: Only commit a recipient on Space when the input is a valid email (#571)
- **Composer**: Attachment reminder now ignores quoted text on reply/forward (#570)
- **Calendar**: Store the event organizer as owner-only to prevent duplicate ORGANIZER/ATTENDEE
- **Calendar**: Strike through cancelled events and mute their reminders (#572)
- **Calendar**: Use `calendarAddress`/`organizerCalendarAddress` for scheduling, drop retired `sendTo`/`replyTo` (#500)
- **Auth**: Keep the session when the auth server is briefly unreachable
- **Shortcuts**: Make keyboard shortcuts layout-agnostic and map by physical position
- **Shortcuts**: Don't toggle mailbox subfolders on Arrow keys while typing
- **Contacts**: Clear the photo on the server by sending `media: null` when removed
- **Plugins**: Preserve the settings slot and privileged tier
- **Pro**: Prompt to save or discard a draft when closing a compose tab via the tab-bar X
- **Pro**: Show the Edit button on draft emails opened in a new tab
- **List**: Shift-click on the checkbox extends the selection (range)
- **CSP**: Allow external/data fonts so email webfonts render
- **Notifications**: Brand push notifications with the configured PWA icon
- **Notifications**: Notification sound preview — base-path prefix and longer default beep
- **Unsubscribe**: Send `mailto:` unsubscribe ourselves instead of via the OS handler
- **Branding**: Apply per-domain favicon override in root metadata (#585)
- **Settings**: Load the trusted-senders address book on the settings page so the count isn't 0
- **Setup**: Clone source when `setup.sh` runs detached from a checkout (#518)
- **Server**: Use a callable `.get` to detect `Headers` in `pickRequestHost`

## 1.7.6 (2026-06-28)

### Breaking Changes

- **S/MIME**: The built-in S/MIME implementation has been removed from core and re-delivered through the new generic crypto plugin hooks (privileged same-origin plugin tier). S/MIME signing, encryption, decryption, certificate management, and the related settings UI now live in a plugin rather than the main app. Deployments that relied on built-in S/MIME must install the S/MIME crypto plugin to retain those features.

### Features

- **Plugins**: Privileged same-origin plugin tier with a crypto API surface
- **Plugins**: Plugin hooks for email details, headers, and source
- **Mail**: Option to hide the total message count on folders (#498)

### Fixes

- **Mail**: Hide the server scheduled folder when the virtual one is shown (#495)
- **Mail**: Stop the unified mailbox from mutating client-returned email objects
- **Composer**: HTML-escape sender and subject in the reply/forward quote header (#482)
- **Calendar**: Send calendar invites by setting `organizerCalendarAddress`
- **Identity**: Sync the default identity (`preferredPrimaryId`) to server settings (#507)
- **Auth**: Support MFA login via the structured auth endpoint
- **Admin**: Show all built-in themes in the admin theme controls (#496)
- **i18n**: Add missing translation keys across 19 locales

## 1.7.5 (2026-06-24)

### Features

- **Mail**: Cross-account "All accounts" views with full group/shared-account support
- **Mail**: Per-account "All Mail" folder selection
- **Mail**: "Download all" button to bundle attachments into a zip (#466)
- **Mail**: Return to the list after deleting or marking the open message unread — configurable (default on)
- **Mail**: Collapse-all-threads action in thread-list selection
- **Calendar**: Option to disable the calendar
- **Composer**: Send-now button on scheduled/delayed messages
- **Composer**: Email a contact or group via the in-app composer
- **Composer**: Split a pasted address list into recipient chips
- **Contacts**: "New address book" creation UI (#415)
- **OAuth**: `OAUTH_AUTHORIZE_URL` to override the authorize endpoint
- **i18n**: Farsi (fa) locale — complete (2654 strings)
- **i18n**: Romanian (ro) locale

### Fixes

- **Composer**: Keep HTML signature styling in the editor and on send
- **Composer**: Guard Send against double-submit
- **Composer**: Strip display names from the `EmailSubmission` envelope addresses
- **Calendar**: Disable iMIP scheduling on calendar import (#411)
- **Mail**: Localize special-folder names by JMAP role (#404)
- **Mail**: Block remaining email tracking vectors (#457)
- **Mail**: Route counter and unread updates to the email's own account in aggregate views
- **Mail**: Fix blank space in plain-text emails
- **Mail**: Fix toolbar re-render when opening emails
- **Mail**: Truncate long subjects so they don't overlap the timestamp
- **Mail**: Strip reply/forward prefixes followed by a full-width colon
- **Mail**: Add breathing room between the unread dot and the avatar
- **Mail**: Isolate per-account state snapshots from leakage and mutation
- **Mail**: Cap filename tokens at the full 200-char limit
- **Spam**: Fetch mailboxes with `accountId` in `markAsSpam`
- **Filters**: Load mailboxes when opened directly (#485)
- **Settings**: Surface server errors on password change and TOTP toggle
- **Send now**: Gate the toolbar label and translate `send_now` across locales
- **Directory**: Fix fetching display names
- **Push**: Reap only relay-confirmed-dead leftover subscriptions
- **i18n**: Add the missing fa locale to the client `IntlProvider` messages map
- **i18n**: Add missing translation keys across 19 locales

## 1.7.4 (2026-06-15)

### Features

- **Mail**: New "All Mail" view across folders and accounts
- **Mail**: Edit contact directly from the email viewer contact sidebar
- **Calendar**: Recurrence editor, set-default calendar, and timezone-aware calendar queries
- **Calendar**: Agenda plugin sidecar
- **Composer**: Email display name support
- **Composer**: Drag-and-drop recipient chips between To/CC/BCC fields, with the address shown in the drag preview
- **Composer**: Avatars in recipient autocomplete suggestions, including directory users
- **Files**: JMAP file/folder sharing in the Files app (#408)
- **Auth**: QR-code SSO login and device pairing between webmail and the mobile app
- **Auth**: Require re-authentication for device pairing and SSO
- **Accounts**: Manage shared/group account settings from the Accounts page
- **Setup**: Opt-in telemetry in the web setup wizard
- **Mail**: Persist the email detail sidebar state

### Fixes

- **Mail**: Preserve line breaks in the generated `text/plain` alternative (#421)
- **Mail**: Fix inconsistent threading of email messages in the inbox and folders
- **Mail**: Stop draft emails from being marked as unread
- **Mail**: Prevent wide email tables from rendering with rotated headers (#409)
- **Mail**: Preserve the folder list when a mailbox refetch hits the concurrent-request limit
- **Mail**: Correct dark-mode background-image inversion and height clipping in the email viewer
- **Calendar**: Dedupe scheduling emails and use Stalwart-compatible calendar filters
- **Calendar**: Redesign the custom recurrence editor to match the modal UI
- **Files**: Don't send the connected-account key as the JMAP `accountId` when sharing files (#408)
- **Routing**: Strip the build-time `basePath` from `router.push` redirects after login (#390)
- **Nav**: Open recent contact emails at `/` instead of 404ing on `/mail`
- **Nav**: Hide the Add App button when `sidebarAppsEnabled` is false
- **Settings**: Move the "Plain Text Only" setting from Reading to Composing (#422)
- **Privacy**: Make telemetry opt-in
- **UI**: Fix the context menu being invisible on first right-click after page load
- **Admin**: Remove the JMAP status from the admin dashboard
- **i18n**: Add missing translation keys across 17 locales

## 1.7.3 (2026-06-04)

### Features

- **Mail**: Inline attachment preview — reliable MIME detection with inline PDF on desktop and mobile
- **Mail**: Preview composer attachments inline (click to open)
- **Mail**: Preview `.eml` (`message/rfc822`) attachments like an email
- **Mail**: Read receipts (MDN, RFC 8098)
- **Mail**: Editable, layout-preserving quote island when replying
- **Mail**: Surface the most severe SPF result and hide the "via" badge on spoofed mail
- **Calendar**: Per-viewer colors for shared calendars (#345)
- **Filters**: Extended filter rules — attachment field and multi-value conditions
- **Settings**: New built-in themes — Aurora Glass and Elastic
- **Settings**: Theme cards render as a mini mailbox mockup from theme colors, with light/dark variant chips
- **Plugins**: Localizable sandboxed plugins (manifest locales + `api.i18n.t`)
- **Plugins**: `/api/translate` proxy and email body exposed to plugins
- **Admin**: Toggle for search-engine indexing (robots)
- **Admin**: `passwordHashFile` in `admin.json`
- **Admin**: `sessionSecretFile` and `oauthClientSecretFile` for file-based secrets in JSON config
- **PWA**: Configurable install screenshots (per-domain)
- **i18n**: Hungarian locale support

### Fixes

- **Files**: Store Files as real `FileNode` hierarchy, migrate legacy flat-named files on load, and list folders via `FileNode/get` so they are visible (#379)
- **Files**: Treat a blob-less `FileNode` as the only folder signal and migrate legacy dir-markers
- **Mail**: Empty Trash for shared and group folders (#387)
- **Mail**: Move mail from a shared group inbox to a personal inbox (#375)
- **Mail**: Preserve the HTML signature when sending a quick reply
- **Mail**: Stop body clipping under the fold when the email sets `html`/`body` `height: 100%`
- **Mail**: Drop single-letter `R:`/`I:` subject prefix tokens and deduplicate localized reply/forward prefixes
- **Mail**: No more 404 console spam for missing sender favicons
- **Auth**: Discover OIDC metadata server-side to avoid CORS failures (#382)
- **Send**: Route the Sent copy to the shared-mailbox account on per-identity send
- **Routing**: Honour `basePath` in the plugin sandbox, `http.post` proxy, and branding
- **i18n**: Localize the PWA install prompt, reply/forward quote header (incl. sender address), `<html lang>`, and per-locale `<head>` description; add missing `settings.folders.role_memos` key
- **Themes**: Plugin slot iframes inherit host font and color tokens
- **Theme**: Gate preview "open in new tab" on inline-safe MIME types
- **Appearance**: Move Themes settings into the Appearance category with a distinct tab icon; clicking the active theme is a no-op
- **UI**: Fix invisible dark-mode borders (border token collided with secondary)
- **UI**: Remove the 16px empty strip beside the collapsed sidebar
- **UI**: Align top bars to a uniform `h-14` height and the account selector header to the search/reply toolbars
- **UI**: Close pane gaps by centering the resize handle on the seam
- **Settings**: Fix section gears permanently hijacking the active tab

## 1.7.2 (2026-05-28)

### Features

- **Mail**: Scheduled send and send delay (#322)
- **Mail**: Drag emails out to the file explorer as `.eml`
- **Mail**: Import emails from `.zip` archives
- **Mail**: "Move to Trash and mark as read" delete action (#323)
- **Mail**: Include group inboxes in the unified mailbox view (#328)
- **Mail**: Locale-aware date format in the email list with a preset picker (#331)
- **Mail**: Allow drag-and-drop into shared mailboxes
- **Composer**: Ctrl/Cmd+Enter sends the open draft
- **Settings**: New Downloads tab with template editor for `.eml` and attachment filenames
- **Settings**: Filename transform settings and an ASCII-only "date (from-to) subject" template
- **Settings**: Post-export action (keep / archive / trash)
- **Settings**: Template for multi-email `.zip` filenames
- **Admin**: Per-domain branding editor with overrides on `/api/config`, manifest, and PWA icon (#332)
- **Admin**: Policy-controlled push relay URL with optional user lock
- **i18n**: `NEXT_PUBLIC_DEFAULT_LOCALE` for fallback UI locale (#243)

### Fixes

- **Mail**: Editable HTML signature in new mail; clean state on every compose entry (#329)
- **Mail**: Report real upload progress with XHR progress events (#333)
- **Mail**: Restore `blob:` in `object-src` and `frame-src` CSP for PDF/HTML previews
- **Mail**: Match user-avatar treatment on quick reply
- **Email viewer**: Stop shattering table cells with `word-break: break-word`
- **Composer**: Scope Ctrl/Cmd+Enter send to the focused composer
- **Composer**: Stop closing the form when editing any field
- **Pro**: Keep the empty viewer pane visible in the split layout
- **Pro**: Prevent an empty main pane when reordering tabs across panes
- **Mobile**: Collapse focus mail layout to multi-line
- **Mobile**: Keep a gutter on bare-HTML and plain-text emails
- **Calendar**: Align continued multi-week events with the week's left edge
- **Calendar**: Show the end date in the event popover for multi-day events (#318)
- **Calendar**: Convert `recurrenceRules` to singular in batch create
- **Calendar**: Handle malformed event dates (#316)
- **Files**: Stop URL-encoding drag-out filenames and preserve Unicode letters
- **Routing**: Prefix remaining `<img>`, favicon, and WebDAV URLs with `basePath` (#319)
- **Routing**: Prefix hand-written URLs with `basePath` for subpath deployments
- **Auth**: `OAUTH_ALLOW_PRIVATE_ENDPOINTS` for split-DNS setups

### i18n

- Add missing translation keys across 16 locales

## 1.7.1 (2026-05-22)

### Features

- **Admin**: Expose PWA branding fields in the admin Branding tab
- **Pro**: Hide empty-state placeholder and collapse the viewer pane in Pro mode so the mail list fills the space

### Fixes

- **Mail**: Preserve inline images when replying (#163)
- **Filters**: Use the canonical `INBOX` mailbox in Sieve filter paths (#313)
- **Mail**: Resolve destination account id to the local namespace on cross-account mailbox drop

## 1.7.0 (2026-05-21)

> **New: Pro mode (experimental).** Opt-in tabbed multi-pane interface for power users. Open multiple mail, calendar, contacts, and file views side-by-side, drag tabs to reorder or split panes at the edges, and work across all logged-in accounts in one shell - cross-account email moves, a unified inbox with search, account-split calendar/contacts/files sidebars, and a per-account "From" dropdown in the composer. Enable from Settings → Appearance; the `proInterface` preference is per-device and not synced.

### Breaking Changes

- **Plugins**: Plugins now run inside a null-origin iframe sandbox and talk to the host over a postMessage RPC bridge. The in-process plugin runtime is gone; the bundled in-tree plugins have been migrated. Third-party plugins built against the old in-process API need to be ported to the sandboxed runtime.
- **Plugins**: Server-managed bundles must be Ed25519-signed by the host and approved by an admin before they load. The host public key is served from `/api/plugin-signing-pubkey` and each bundle response carries the signature in the `X-Bundle-Signature` header. User-uploaded bundles still load unsigned, but managed marketplace and dev-folder bundles do not.
- **Plugins**: `bundleHash` is now a full SHA-256 over the bundle. Legacy short hashes are migrated on first load; any out-of-band tooling that pinned the old hash format needs to be updated.

### Features

- **Pro**: Tabbed shell with drag-to-reorder, drag-to-edge to split, side-by-side panes, and pane-aware responsive layout with a scoped sidebar overlay
- **Pro**: Auto-redirect to the Pro shell when Pro mode is on; `proInterface` is kept per-device instead of syncing
- **Pro**: Multi-account mail sidebar with client routing and a per-account mailbox cache
- **Pro**: Unified mailbox always visible, with full-text search
- **Pro**: Cross-account email moves
- **Pro**: Multi-account calendar sidebar split into owned vs shared per account
- **Pro**: Multi-account contacts and a cross-account file picker
- **Pro**: Composer From dropdown grouped by account
- **Plugins**: Per-plugin admin approval workflow with Ed25519 bundle signing verified on load
- **Plugins**: Marketplace update flow for installed plugins and themes
- **Setup**: Allow the setup wizard over plain HTTP with a dismissable warning gate
- **Setup**: Warn when the JMAP URL points at a local-only host
- **Account**: List and reorder logged-in accounts from settings (#282)
- **Mail**: Mobile handoff page with JMAP authentication verification for cross-device OAuth
- **Mail**: Pluggable reply/forward quote header (#295)
- **Calendar**: Support multiple flexible event reminders (#170)
- **Admin**: Expose PWA, app identity, and extension directory keys in the JSON config (#312)
- **Admin**: Surface OAuth scope settings and wire up orphaned admin policy gates

### Security

- **Plugins**: Pin parent origin in the iframe bridge to block cross-frame postMessage
- **Plugins**: Ignore plugin-supplied `target` in `ui.openExternalUrl` to block host-frame hijack
- **Plugins**: Validate plugin/theme id in marketplace install to block path traversal
- **Plugins**: Prevent plugin config from leaking to non-admin users
- **Admin**: Gate admin routes against cross-origin CSRF
- **Auth**: Bind Stalwart auth context to the credential, not the cookie-claimed username
- **Auth**: Validate OAuth discovery endpoints against SSRF
- **Mail**: Tighten HTML sanitization at plain-text email, signature, and i18n render sites
- **Mail**: Block script-bearing MIME types from inline attachment preview
- **Mail**: Escape print-window fields and re-sanitize body to block XSS
- **S/MIME**: Stop persisting passphrases in `sessionStorage`
- **API**: Correct regex for valid API POST path validation

### Fixes

- **Mail**: Serialize draft autosave with send to stop replies stalling in Drafts (#303)
- **Mail**: Omit empty cc/bcc from `Email/set` so the server does not emit a bare `Cc:` header (#301)
- **Mobile**: Allow adding contacts from the mail recipient popover (#306)
- **Mobile**: Prevent dual-scroll and use full width for mail content
- **Mobile**: OAuth handoff flow
- **Calendar**: Scope iCal subscriptions per JMAP account; fix refresh and clear
- **Calendar**: iCal subscription refresh, rollback, and URL normalization
- **Calendar**: Show avatars in the calendar/address book sharing menu
- **Contacts**: Normalize malformed contact photo data URIs (#307)
- **Identity**: Clear identity signature fields when emptied
- **Identity**: Show size cap on identity signature fields
- **Identity**: Allow table-based layouts in the HTML signature sanitizer
- **Plugins**: Load `globals.css` and Geist font in the plugin sandbox iframe
- **Plugins**: Sync plugin slot iframe height with reported content height
- **Plugins**: Use plugin slot offer snapshots for `useSyncExternalStore`
- **Plugins**: Trust the directory version on marketplace install and update
- **Filters**: Prevent duplication of Bulwark rules with literal braces in values
- **Setup**: Defer setup wizard HTTP detection to avoid hydration mismatch
- **Routing**: Anchor unmatched URLs into `main` so 404 renders
- **Routing**: Respect server-resolved locale on first visit (#309)
- **Routing**: Split app into `(main)`/`(sandbox)` route groups so the plugin iframe hydrates properly
- **Files**: Stop parent directory navigation from jumping to root
- **Build**: Stop pulling `node:dns` into the client bundle via OAuth discovery
- **UI**: Toggle recipient popover when clicking the name again
- **UI**: Remove white halo around photo avatars

### i18n

- Add missing translation keys across 16 locales

## 1.6.7 (2026-05-17)

### Features

- **Contacts**: vCard 4.0 parsing and generation support
- **Admin**: Master-user impersonation route with `app-top-banner` plugin slot rendered on every authenticated page
- **Admin**: Allow admin password overwrite during setup recovery
- **Setup**: HTTPS requirement warning in the setup wizard
- **Mobile**: Show details toggle and expandable panel for sender info

### Performance

- **Calendar**: Speed up calendar invitation banner load

### Security

- **Mail**: Sandbox thread email HTML in `srcDoc` iframe with a CSP `<meta>` tag
- **Admin**: Redact sensitive config secrets from the admin API response
- **Admin**: Make impersonation cookies session-only

### Fixes

- **Auth**: Read `OAUTH_SCOPES` at runtime instead of build time
- **Auth**: Use a relative `Location` header in redirects
- **Auth**: Adopt orphan session cookie on first SPA load
- **Mail**: Per-account push subscriptions so multi-account notifications work (#298)
- **Mail**: Close attachment preview when clicking outside the content area
- **Mail**: Pin quick reply to the bottom for short emails
- **Mail**: Show "no body content" instead of an infinite skeleton for bodyless emails
- **Mail**: Show contact popup when clicking the sender name in the email header
- **Mail**: Prevent long addresses from overflowing email details columns (#297)
- **Mobile**: Align quick reply with the mobile bottom toolbar
- **Mobile**: Respect safe-area insets on mobile bottom bars
- **Mobile**: Pad `safe-area-inset-top`
- **UI**: Apply dark background to the email content wrapper in dark mode
- **UI**: Improve dark mode background colors in the email viewer
- **UI**: Add viewport export with `initialScale: 1`
- **UI**: Strip the Stalwart master-user `%` suffix from the displayed account
- **Plugins**: Warn and block install when the app version is below the plugin's `minAppVersion`
- **Plugins**: Register `app-top-banner` in plugin-store `SLOT_NAMES`
- **Plugins**: Carry `configSchema` + `settingsSchema` through marketplace install
- **Build**: Add `outputFileTracingExcludes` to reduce Turbopack memory tracing

### i18n

- Add missing translation keys across 16 locales

## 1.6.6 (2026-05-15)

### Features

- **Mail**: Sync onboarding completion state across devices so the welcome flow only runs once per account (#285)
- **Mail**: Distinct icons for Shared, Important, Memos, Scheduled, and Snoozed folders (#288)
- **Compose**: Raise HTML identity signature length cap to 50,000 characters
- **Compose**: Allow `<img>` tags in HTML identity signatures for inline logos and banners

### Fixes

- **Files**: Hide Files settings entry and sidebar nav when the `filesEnabled` policy is off (#291)
- **Admin**: Honor the `cookieSameSite` admin config override instead of always defaulting (#284)
- **UI**: Standardize punctuation in tooltips and inline comments across locales

### i18n

- Add Danish localization
- Clean up Danish locale wiring and sort the language picker alphabetically (#286)

## 1.6.5 (2026-05-13)

### Features

- **Protocol**: Register as the system handler for `mailto:` and `webcal:` links from a new protocol handler settings page
- **Protocol**: Account picker for protocol links when multiple accounts are connected
- **Protocol**: Import-or-subscribe choice for detected webcal calendars
- **Protocol**: Reuse the open PWA/session for `mailto:` links instead of always opening a new tab
- **UI**: Route account avatars through the shared `Avatar` component for consistent fallbacks (#278)

### Fixes

- **Calendar**: Support HTTP basic auth in iCal subscription URLs (#275)
- **Admin**: Honor admin-uploaded favicon in root metadata (#274)
- **Admin**: Honor `NEXT_PUBLIC_BASE_PATH` in admin sidebar nav links (#271)
- **UI**: Broaden body font stack so Thai (and other non-Latin scripts) render correctly in subjects, sender names, and other chrome (#265)

## 1.6.4 (2026-05-11)

### Web Setup Wizard

First-launch web setup wizard. New installs no longer need to hand-edit `.env.local` - point a browser at the container and the wizard probes the JMAP server(s), configures OAuth/OIDC, generates the session secret, accepts branding uploads, and provisions the initial admin password. Admin storage is now split into `ADMIN_CONFIG_DIR` (operator-authored, mountable read-only after setup) and `ADMIN_STATE_DIR` (runtime audit log and login timestamps); the legacy `ADMIN_DATA_DIR` keeps working for existing installs.

### Features

- **Setup**: Web setup wizard with multi-step flow: Server, Auth, Security, Logging, Branding, Review, Admin
- **Setup**: Admin config/state directory split with optional `ADMIN_CONFIG_READONLY` for immutable deployments (#226)
- **Setup**: File uploads on the wizard branding step
- **Setup**: Redesigned review step with grouped summary and an advanced toggle for the full config
- **Setup**: Require explicit confirmation when JMAP probe finds no session
- **Mail**: Drag attachments out of the viewer to the local file system (#267)
- **Mail**: Reading Pane at Bottom mail layout (#262)
- **Mail**: Configurable signature position - above or below quoted text (#266)
- **Mail**: Signature position is now searchable from the email behavior settings
- **Mail**: Show avatar in Focused list for compact density and above
- **Mail**: Align Focused list preview with other layout previews
- **Compose**: From-header override in the composer with catch-all auto-reply, replies to an alias on a domain you own pre-fill the alias as the sender even when it isn't a configured identity (#246)

### Performance

- **Mail**: Prefetch initial email data on login
- **Auth**: Parallelize login round-trips and drop redundant JMAP re-verify

### Fixes

- **Auth**: Skip upstream JMAP reverify for trusted URLs (#237)
- **Auth**: Show account identity in the switcher header instead of the sending alias
- **Compose**: Fall back to the primary identity signature on reply
- **Setup**: Drop redundant first-login banner about removing `ADMIN_PASSWORD` (#222)
- **UI**: Consistent notice cards for server probe results

### i18n

- Add missing translation keys across 15 locales

## 1.6.3 (2026-05-08)

### Features

- **Mail**: Lift 5-account cap on HTTP/2
- **Mail**: Import `.eml` files via folder right-click menu

### Fixes

- **Mail**: Trim leading whitespace from email list preview
- **Mail**: Fall back when only the truncation indicator remains in email preview
- **Mail**: Hide files/contacts nav items when JMAP server lacks support
- **Viewer**: Preserve emoji colors in dark mode
- **Viewer**: Prevent white-on-white in dark mode for nested `bgcolor` containers
- **Viewer**: Render plain-text-only emails as text, not HTML
- **Viewer**: Render HTML-only emails and redesign external content prompt
- **Viewer**: Pad Word/Outlook HTML email rendering
- **Compose**: Redesign quick reply to match sender/banner layout
- **Compose**: Disable StarterKit's bundled link/underline to avoid duplicate extensions
- **Sharing**: Request `shareWith` explicitly so calendar/address book shares survive a re-login (#257)
- **UI**: Strip leading punctuation when computing avatar initials
- **Mobile**: Hide email hover actions

### i18n

- Add missing translation keys across 15 locales

## 1.6.2 (2026-05-06)

### Features

- **Plugins**: Hot-reload and dev-folder loading for live plugin development
- **Plugins**: On-demand `src/` bundling via esbuild
- **Plugins**: New `http:fetch` permission and `httpOrigins` manifest field
- **Plugins**: `onBeforeEmailSend` hook with `fromEmail` exposed on `OutgoingEmail`
- **Plugins**: Project `EmailReadView` for the email-banner slot and expose auth results
- **Plugins**: Ingest icon, banner, and screenshots from the source repo
- **Plugins**: Restrict plugin and theme install/uninstall to the admin dashboard
- **Mail**: Multi-server JMAP support
- **Settings**: Fulltext search across the settings sidebar
- **Settings**: Sub-result rows with highlight in settings search
- **Settings**: Surface plugin settings as search sub-results
- **Settings**: Remove experimental tags from themes, plugins, and sender favicons
- **Viewer**: Redesigned external-mail banner above attachments
- **Calendar**: Calendar invitation banner expands on row click
- **Calendar**: Calendar invitation banner is now collapsible

### Fixes

- **Admin**: Collapse admin panel into a single tabbed page
- **Plugins**: Inline plugin configure panel to avoid dev-mode hang
- **Plugins**: Resolve `PLUGIN_DEV_DIR` plugins in admin config route
- **Plugins**: Add missing body type assertion in `createPluginAPI` fetch options
- **Plugins**: Propagate `settingsSchema`
- **Settings**: Highlight plugin and theme cards in search results
- **Settings**: Open plugin card on first click of a setting sub-result
- **Settings**: Drop ghost sub-results from account and language search
- **Settings**: Improve search highlight styling
- **Viewer**: Show notification banners above attachments
- **Viewer**: Rework S/MIME banner to match calendar invitation
- **Viewer**: Close PDF preview on Escape before email viewer
- **Viewer**: Render PDF previews via `<object>` with `blob:` in object-src CSP (#253)
- **Calendar**: Align invitation icon with sender avatar column
- **Calendar**: Fix invitation picker clipping (#250)
- **Auth**: Read `activeAccountId` from authStore in account selectors
- **UI**: Adjust toast item border radius and progress bar styles
- **UI**: Remove fly-in animation from context menu submenus
- **i18n**: Add missing Czech flag icon

### i18n

- Add missing translation keys across 15 locales

## 1.6.1 (2026-05-04)

### Features

- **Updates**: Update-available detection with non-dismissible notice and dev-reload refresh
- **Plugins**: New plugin hooks for compose, attachments, search, lifecycle, and routing
- **Sharing**: Share indicators for calendars and contacts, updated JMAP capabilities (#244)
- **Mail**: Auto-add recipients to trusted senders when replying
- **Identity**: Sanitize identity display name to prevent invalid `From` headers

### Fixes

- **Mobile**: Synchronize mobile submenu view with browser history for better navigation
- **Viewer**: Update email viewer styles to improve overflow handling
- **Auth**: Ensure `cookieSlot` consistency during account updates in auth store
- **Auth**: Thread per-account cookie slot through OAuth flows
- **Calendar**: Square the colored left marker on calendar events
- **About**: Show git commit in About instead of "unknown"

### i18n

- Update mailbox context menu translations across 12 locales

## 1.6.0 (2026-05-01)

### Features

- **Deployment**: Subpath deployment support via `NEXT_PUBLIC_BASE_PATH` environment variable
- **Mail**: Image attachment thumbnails and preview chips
- **Mobile**: Reworked mobile mail viewer toolbar
- **Mobile**: Mobile-friendly settings panel
- **Mobile**: Mobile-friendly admin panel
- **Mail**: Redesigned expanded details panel
- **Mailbox**: Show full path in mailbox context menu header with intelligent path shortening

### Fixes

- **Viewer**: Respect per-email dark mode toggle when "always show in light mode" is on
- **Navigation**: Scroll apps list in navigation rail to prevent overflow
- **Context menu**: Clamp submenu inside viewport
- **Context menu**: Prevent context menu from clipping below viewport
- **Context menu**: Prevent jump and animation on open
- **Mail**: Stop silently destroying emails when trash mailbox isn't found (#195)
- **Mail**: Preserve list scroll position when tagging an email
- **Mail**: Render below-header overflow popup outside clipped row
- **Mail**: Collapse below-header attachments to single row with overflow pill
- **Push**: Fix push preview JMAP query
- **Tour**: Navigate tour to mailbox when starting from another page
- **i18n**: Add `useTranslations` for "selected emails" and "cancel" on email list batch operations

### i18n

- Translate SPF/DKIM/DMARC tooltips
- Add missing keys across 14 locales

## 1.5.4 (2026-05-01)

### Features

- **PWA**: Web push notifications for new inbox mail (#233), with click-through to open the message
- **Composer**: Insert and edit tables in rich-text emails (#236)
- **Mail**: Configurable sub-addressing delimiter character (#239)
- **i18n**: Turkish localization
- **i18n**: Missing keys filled in across 15 locales

### Fixes

- **Mail**: Set In-Reply-To and References headers on replies (#234)
- **Mail**: Persist htmlBody in drafts to preserve rich formatting (#236)
- **Auth**: Pin JMAP auth verification to the configured server URL (#237)
- **Auth**: Evict unrecoverable basic-auth accounts on reload
- **Notifications**: Scope new-mail notifications to genuine inbox deliveries
- **Notifications**: Extend PushVerification timeout and clean up leftover subscriptions
- **Viewer**: Smooth out body load to prevent flicker on first render
- **Viewer**: Prevent iframe flash when loading images or trusting the sender
- **Viewer**: Pad bare HTML emails like plain-text mails for consistent layout
- **Viewer**: Light-mode override now only affects body content
- **Viewer**: Detect `<style>` tag when applying padding
- **Viewer**: Drop iframe border-radius
- **Calendar**: Localize event start date in detail popover and event modal
- **Dev**: Include http protocol in connect-src for development mode CSP

## 1.5.3 (2026-04-28)

> **New:** Help shape Bulwark Webmail. Each instance now sends a lightweight daily heartbeat (version, platform, bucketed account counts, feature toggles - never message data or PII) so we can see which platforms and features actually get used and prioritize fixes where they matter most. You're in control: opt out any time from **Admin → Telemetry** or by setting `BULWARK_TELEMETRY=off`. Full schema in the [privacy notice](https://bulwarkmail.org/docs/legal/privacy/telemetry).

### Features

- **Telemetry**: Anonymous instance telemetry, on by default. Reports schema version, platform, bucketed account counts, and feature toggles only - disable from the admin UI, with `BULWARK_TELEMETRY=off`, or by clearing the endpoint
- **Telemetry**: Track unique logins (HMAC'd per instance, 90-day retention) so the heartbeat can report bucketed account totals without storing usernames
- **Plugins**: Theme API v2 with token compiler and skin slot
- **Plugins**: Extension preview page and detailed extension info API
- **Calendar**: Right-click context menu on empty calendar space
- **Docker**: Persistent named volume for telemetry data so the instance id and admin's consent choice survive container upgrades

### Fixes

- **Security**: Block telemetry endpoint from pointing at internal/loopback hosts (validation + DNS-rebind re-check at fetch time)
- **Security**: Harden plugin config, TOTP token exchange, and branding file serving
- **Mail**: Batch shortcuts now act on the multi-selection when one is present (#228)

## 1.5.2 (2026-04-27)

### Features

- **Plugins**: New `composer-sidebar` slot and `ui:composer-sidebar` permission - plugins can now render a panel on either side of the New Message dialog. See `repos/subway-surfers` for an example
- **Plugins**: Manifests can declare `frameOrigins` - a strictly-validated list of `https://host` origins the plugin needs to embed. The proxy reads the union from enabled plugins and merges it into the host CSP `frame-src`, so the host CSP no longer needs to know about specific embed providers
- **Calendar/Contacts**: JMAP sharing for calendars and address books
- **i18n**: Czech language support

### Fixes

- **Security**: Validate URLs before outbound fetch
- **Calendar**: Prevent drag creation on touch events in the time grid
- **Contacts**: Emit RFC 9553 name kinds and decode QUOTED-PRINTABLE in vCard import (#224, #187)
- **Mail**: Hide preview line in compact density to match settings preview (#223)
- **Proxy**: Inline matcher for Next.js proxy and drop unnecessary Node.js runtime config
- **i18n**: Portuguese fixes for "ficheiro" and "contactos" variants

## 1.5.1 (2026-04-25)

### Features

- **Stalwart**: OAuth auto-setup with dialog and validation for origin and issuer URLs
- **Mail**: Right-click context menu on the folders sidebar
- **Mail**: Replace folder `prompt()` calls with a proper modal dialog
- **Calendar**: Add 'Today' button to the desktop calendar toolbar
- **Junk**: Setting to show avatars in the Junk folder (off by default)

### Fixes

- **Admin**: Restore admin panel after Stalwart v0.16 REST API removal
- **Viewer**: Restore broken viewer toolbar actions and improve the mobile menu (#220)
- **Folders**: Stop flicker on background folder refresh
- **Email**: Preserve search/filter on batch move and archive
- **Email**: Preserve search/filter when moving emails via drag-drop
- **i18n**: Improve Korean flag

## 1.5.0 (2026-04-22)

### Breaking Changes

- **Self-service portal now needs Stalwart 0.16+**: Stalwart dropped its self-service HTTP API in 0.16.0 and replaced it with JMAP. Bulwark Webmail only talks to the new JMAP endpoint, so the self-service portal (account settings, app passwords, API keys) requires Stalwart 0.16 or newer. `STALWART_API_URL` is deprecated, these actions go through the normal JMAP session.

### Features

- **Stalwart**: Migrate Stalwart management API to JMAP `x:` methods for Stalwart 0.16
- **Admin**: Add API Keys management and IP allowlist for App Passwords
- **Contacts**: Revamp contact detail view with filters, photo, print, and duplicate actions
- **Contacts**: Add contact activity component showing recent emails and upcoming events
- **Contacts**: Add right-click context menu
- **Contacts**: Group contacts by first letter with sticky section headers, toggleable in settings
- **Calendar**: Support resizing events from the top edge
- **Calendar**: Add timezone-aware formatting for event start times and update `utcEnd` on duration change
- **Calendar**: Optimize layout of overlapping events
- **Calendar**: Add collapsible details to calendar invitation banner
- **Email**: Implement batch archiving and bulk moving of emails
- **Email**: Show full folder path in move/drop toast
- **Settings**: Reorganize settings into 6 groups with clearer tabs
- **Navigation**: Add account-addition button to the navigation rail
- **Mobile**: Streamline email viewer header layout
- **Mobile**: Pass `isMobile` through calendar views and time-grid interactions

### Fixes

- **Mailbox**: Retry mailbox fetch on first login to handle lazy provisioning (#217)
- **Mailbox**: Use fresh state in archive handling to avoid stale mailbox data
- **Mailbox**: Improve error message on mailbox creation failure
- **Auth**: Skip `checkAuth` on route change when already authenticated
- **Auth**: Clean up unused imports and improve TOTP QR code rendering
- **UI**: Align hover styles and selection-toggle target with focused item
- **UI**: Read `matchMedia` synchronously on client to prevent layout flicker

### Refactor

- **Settings**: Remove Stalwart API URL configuration (now derived via JMAP)

### Chore

- **i18n**: Add missing translation keys
- **Deps**: Bump dependencies to latest compatible versions

## 1.4.14 (2026-04-16)

Thank you for your donations:

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

**One-time**

- [@mkorthaus-private](https://github.com/mkorthaus-private)
- [@boris22100](https://github.com/boris22100)

**Monthly**

- [@pr0ton11](https://github.com/pr0ton11)

### Features

- **Email**: Add unified mailbox across accounts and sidebar icons toggle
- **Email**: Enhance email deletion and spam handling with improved parameterization
- **Sieve**: Enhance external rule handling in parser and store (#201)
- **Plugins**: Add i18n API, render hooks, and new intercept hooks to plugin system
- **PWA**: Dynamic PWA manifest with configurable name, description, and icons
- **PWA**: Show app name and logo in install prompt
- **i18n**: Add Ukrainian language with flags and missing translation keys
- **i18n**: Configurable locale prefix via `NEXT_PUBLIC_LOCALE_PREFIX`
- **API**: Add `apiFetch` helper for mount-prefix-aware API calls

### Fixes

- **Calendar**: Send iMIP invitation emails when creating or updating calendar events (#192)
- **Calendar**: RFC 5545/6047 compliance for outgoing iMIP calendar emails
- **Calendar**: Add `calendarAddress` and `replyTo` to participants for Stalwart compatibility (#189, #192)
- **Calendar**: Improve CalDAV task detection for external clients like Thunderbird (#84)
- **Email**: Hide ICS attachments from attachment list when invitation banner is shown
- **Email**: Send before storing in Sent via `onSuccessUpdateEmail` (#188)
- **Email**: Standardize tag naming and fix unknown keyword display (#184, #185)
- **i18n**: Skip intl middleware for paths already containing a locale prefix
- **Docs**: Document PWA and branding env vars in `.env.example`
- **Docs**: Use `company` consistently in `.env.example` branding comments

## 1.4.13 (2026-04-12)

Thank you for your donations:

**One-time**

- [@boris22100](https://github.com/boris22100)
- [@mkorthaus-private](https://github.com/mkorthaus-private)

**Monthly**

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

### Features

- **Contacts**: Store trusted senders in a dedicated JMAP address book (#176)
- **Email**: Warn on send when attachment keyword found but no file attached (#172)
- **Email**: Enable keyword reordering (#174) and multi-tag support per email (#173)
- **PWA**: Add "don't remind me again" option to install prompt
- **Auth**: Add `SESSION_SECRET_FILE` and `OAUTH_CLIENT_SECRET_FILE` environment variable support
- **Plugins**: Add `onAvatarResolve` plugin hook
- **Docker**: Publish main and dev branches as separate GHCR packages

### Fixes

- **Email**: Style links in plain text emails
- **Email**: Seed list history entry when app initializes on an email view
- **Email**: Remount composer on draft edit and preserve identity (#60)
- **Contacts**: Display contact names stored in `name.full` (#179)
- **Contacts**: Fix category dropdown blocking Save button in contact form (#177)
- **Contacts**: Resolve TS error from optional `name.components` in vCard parser
- **Search**: Search all folders when filtering emails by tag (#175)
- **Auth**: Include mount prefix in SSO redirect URI when app is served under a subpath
- **PWA**: Correct PWA icons with proper sizing, transparency, and dark/light mode support

## 1.4.12 (2026-04-09)

Thank you for your donations:

**One-time**

- [@mkorthaus-private](https://github.com/mkorthaus-private)

**Monthly**

- _You? [Become a sponsor!](https://github.com/sponsors/bulwarkmail)_

### Features

- **PWA**: Add PWA support with service worker and install prompt
- **Calendar**: Add birthday calendar feature with settings and localization
- **Calendar**: Clamp February 29 birthdays in non-leap years
- **Identity**: Add automatic identity synchronization (#167)
- **Plugins**: Disable plugins by default and require admin approval
- **Plugins**: Replace auth header exposure with a secure HTTP proxy API for plugins
- **Auth**: Add configurable OAuth scopes and cookie security via environment variables
- **Email**: Sync mail view to browser history for back/forward navigation
- **Contacts**: Add ability to rename address books (#152)
- **UI**: Add version badge in settings
- **i18n**: Add Latvian (lv) locale support
- **i18n**: Add Polish language support
- **i18n**: Add Korean language support
- **i18n**: Add Simplified Chinese (zh_CN) locale support

### Fixes

- **Email**: Show recipient instead of sender in Sent and Drafts folder lists
- **Email**: Embed dropped images as data URLs and prevent duplicate attachments (#163)
- **Email**: Fix logic for marking email as read in EmailViewer
- **Email**: Fix archive action passing MouseEvent as argument
- **Mailbox**: Preserve search filters on push-triggered mailbox refresh (#164)
- **Mailbox**: Align shared account folders with primary folders (#151)
- **Mailbox**: Fetch mailboxes on mount in FolderSettings when store is empty
- **Mailbox**: Improve mailbox deletion error handling
- **Calendar**: Improve calendar event retrieval by batching requests to avoid server limits (#141)
- **Calendar**: Compute per-occurrence UTC start/end in recurrence expansion (#116)
- **Calendar**: Guard against undefined trigger in calendar event alert popover (#143)
- **Files**: Stream WebDAV PUT uploads to avoid buffering in memory (#162)
- **Files**: Prune recent files against server nodes on refresh (#146)
- **Files**: Fix file deletion logic to update recent files and handle errors (#146)
- **Files**: Extend file drop zone to fill remaining viewport height
- **Files**: Fallback to application/octet-stream for long MIME types
- **Security**: Replace unguarded crypto.randomUUID() with safe generateUUID() utility
- **Security**: Validate plugin HTTP post URL against origin with regression tests
- **Security**: Allow blob images in CSP for inline drag-and-drop (#163)
- **Auth**: Resolve settings sync identity mismatch for OAuth/SSO sessions (#127)
- **Contacts**: Fix address book ID namespacing for shared contacts in create and update operations (#133)
- **UI**: Fix focused mode expanding beyond screen bounds (#156)
- **API**: Handle 403 on principal fetch without console error
- **API**: Enhance error handling in Stalwart API responses

## 1.4.11 (2026-03-31)

### Features

- **Logging**: Add logging categories for better log management

### Fixes

- **Security**: Harden security with CSP enforcement, SSRF redirect validation, reenabled S/MIME chain verify, IP spoofing prevention, and PDF iframe sandbox
- **Security**: Harden proxy authentication and SSRF defenses
- **Security**: Block plugins with dangerous JS patterns and enforce strict session secret length validation
- **S/MIME**: Add self-signed certificate detection and update status messages for S/MIME signatures
- **Email**: Auto-focus input fields in email composer for improved user experience (#126)
- **Mailbox**: Prevent orphaning of nested mailboxes by restricting deduplication to root-level folders
- **JMAP**: Strip server-immutable fields from updates before sending to JMAP (#128)
- **Files**: Update file feature disabled messages and add stability warnings
- **i18n**: Add missing translation keys to all non-English locales

## 1.4.10 (2026-03-31)

### Features

- **Plugins**: Add plugin configuration UI with schema-driven admin config page, calendar event action slot, and Jitsi Meet plugin
- **Calendar**: Implement client-side recurrence expansion for calendar events
- **Calendar**: Add iCal subscription editing and batch event import
- **Calendar**: Add hover preview settings and functionality
- **Calendar**: Add virtual location input for calendar events (#121)
- **Email**: Add reply-to addresses support in email composer
- **Email**: Add mail layout settings and update email list components
- **Email**: Add auto-select reply identity feature with settings and localization
- **Email**: Enhance compose functionality with button integration and translations
- **Filters**: Preserve activation state when updating or creating Sieve scripts to avoid deactivating server-managed vacation scripts
- **Filters**: Skip server-managed vacation script in Sieve script handling
- **Settings**: Add support for custom JMAP server endpoints in login and settings
- **Settings**: Add folder expansion state management and settings navigation
- **UI**: Add options to hide account switcher and show account avatars on navigation rail
- **i18n**: Add JMAP server endpoint labels and hints in multiple languages
- **i18n**: Add missing translation keys to all non-English locales

### Fixes

- **Security**: Patch critical auth bypass and credential leak vulnerabilities
- **Security**: Support 3DES S/MIME decryption by importing legacy RSAES-PKCS1-v1_5 keys and add diagnostic logging (#35)
- **Security**: Account isolation, auto-import signer certs, and no-key error handling (#35)
- **Calendar**: Fix JSCalendar 2.0 recurrenceRule single-object compatibility (#116)
- **Calendar**: Enhance calendar event handling to distinguish between events and tasks
- **Calendar**: Link existing events to target calendar during iCal import instead of skipping (#113)
- **Calendar**: Deduplicate UIDs during iCal import to prevent mass failures (#113)
- **Calendar**: Fix events disappearing after iCal import/subscription refresh
- **Calendar**: Enhance calendar event handling with full-day detection and layout adjustments
- **Calendar**: Use UTC timestamps for timed event rendering
- **Calendar**: Work around Stalwart not returning Task objects via CalendarEvent/query
- **Email**: Enhance email loading and deduplication logic in email store (#119)
- **Email**: Ensure draft editing function is called correctly in EmailViewer component (#60)
- **Email**: Match hover action background to selected row state
- **Email**: Align tag counts with mailbox folder counts in sidebar
- **Auth**: Handle 2FA/TOTP session expiry with basic auth (#117)
- **Mailbox**: Improve mailbox tree logic and enhance mailbox handling with logging (#118)
- **UI**: Improve dark mode handling for media elements and background images
- **UI**: Adjust account list spacing and remove push connection indicator
- **UI**: Fix nested button in theme card

## 1.4.9 (2026-03-27)

### Features

- **Admin**: Add Stalwart admin authentication, sidebar access, and a reorganized dashboard with dedicated policy sections
- **Plugins**: Add plugin/theme admin dashboard, harness tooling, forced enable or disable controls, managed policy enforcement, and a resizable detail sidebar
- **Filters**: Add vacation responder management with Sieve generation and parsing, UI integration, and improved sync preservation
- **Email**: Add plain text only composer mode, optional conversation threading disable, configurable hover action placement, and OAuth app password support
- **UI**: Add drag-and-drop customization for sidebar apps
- **Files**: Use dynamic server-configured maximum upload sizes
- **i18n**: Add Russian locale support and complete missing translation strings for recent task features

### Fixes

- **Calendar**: Improve date parsing and event normalization, prevent calendar page re-render loops, ensure unique ICal subscription IDs, and create all-day events with correct JSCalendar midnight handling
- **Email**: Respect the configured mark-as-read delay in EmailViewer and fetch full email content when needed while editing drafts (#60, #95)
- **Auth**: Improve network error handling, add JMAP rate limiting handling, and enhance settings retrieval and persistence diagnostics (#100, #104)
- **UI**: Improve mobile layout behavior on contacts and calendar pages (#103)
- **Themes**: Repair theme ZIP bundle handling and enforce admin theme locks correctly
- **Code Quality**: Resolve outstanding ESLint warnings across the codebase

## 1.4.8 (2026-03-23)

### Features

- **Email**: Add support for marking emails as answered or forwarded and display status icons in email list and thread views
- **Email**: Enhance identity selection by supporting sub-addressing (plus addressing) in email composer
- **Settings**: Add notification settings with sound picker, preview playback, and configurable alert sounds
- **Settings**: Add default mail program settings with localization support across all locales
- **Auth**: Implement path prefix handling for OAuth callbacks and login redirects, enabling reverse proxy deployments
- **Validation**: Add all multi-part TLDs for domain validation in favicon API (#81)

### Fixes

- **Calendar**: Fix bugs in duration parsing, RFC compliance, and event handling across calendar components
- **Calendar**: Detect tasks created by external CalDAV clients such as Thunderbird
- **Settings**: Enhance account settings with username and authentication method display (#90)

## 1.4.7 (2026-03-21)

### Features

- **Calendar**: Add task management features with task creation, editing, and status tracking
- **Calendar**: Add option to show week numbers in mini-calendar
- **Email**: Add resizable image component and rich text editor with image upload support
- **Files**: Support uploading folders via drag-and-drop and toolbar button
- **Filters**: Add expanded visual view for filter rules
- **Auth**: Add non-interactive SSO login flow for embedded/iframe deployments (#69)
- **DevOps**: Add separate Docker build workflow for releases and dev branch images

### Fixes

- **Calendar**: Handle updates and deletions for synthetic JMAP IDs in calendar events with fallback to destroy and recreate
- **Security**: Extend CryptoEngine to support legacy algorithms and integrate with LinerEngine for decryption
- **Auth**: Refactor logout to use synchronous flow with full page redirect
- **Email**: Update iframe sandbox attributes to allow popups to escape sandbox
- **i18n**: Add missing translation keys across all locales
- **Docker**: Update .env.example to clarify Docker volume mounting for settings data directory

## 1.4.6 (2026-03-21)

### Features

- **Demo**: Add full demo mode with fixture data for emails, calendars, contacts, files, filters, identities, mailboxes, and vacation responses
- **Demo**: Implement JMAP client interface abstraction to support demo and live backends
- **Contacts**: Add no-category filter, drag-and-drop to category, and category combo box in contact form
- **Email**: Add hover actions for emails with configurable quick-action buttons
- **Settings**: Implement keyword migration functionality for upgrading legacy email tags
- **Security**: Enhance S/MIME certificate extraction and add legacy PBE (password-based encryption) support
- **Tour**: Add interactive guided tour overlay for new user onboarding

### Fixes

- **Settings**: Add missing `showTimeInMonthView` and `showOnMobile` type definitions to settings store
- **UI**: Adjust padding and size of sidebar buttons for improved layout

## 1.4.5 (2026-03-20)

### Features

- **Calendar**: Add prev/next navigation buttons and date label to desktop calendar toolbar
- **Calendar**: Add pending event preview functionality to calendar views and event modal
- **Calendar**: Add setting to show event start time in month view
- **Contacts**: Implement pagination for fetching contacts with maxObjectsInGet capability
- **Email**: Add attachment position setting in email settings
- **Layout**: Add mobile visibility toggle for sidebar apps
- **Error**: Add NotFound component to handle 404 errors and redirect unauthenticated users

### Fixes

- **Auth**: Enhance account switching logic and clear stores on account change
- **Auth**: Improve account restoration logic and handle stale accounts
- **Auth**: Improve draft handling in email composer and enhance session cookie verification
- **Calendar**: Expand recurring events in CalendarEvent/query so individual occurrences are returned (#65)
- **Calendar**: Validate event start field when fetching calendar events
- **Calendar**: Auto-scroll agenda view to today's events and include today's date in groups
- **Calendar**: Correct JSX syntax in CalendarToolbar component
- **Dependencies**: Update flatted to 3.4.2
- **DevOps**: Use native ARM runners instead of QEMU for Docker builds
- **DevOps**: Enhance health check with detailed memory diagnostics and stable liveness probe

## 1.4.4 (2026-03-19)

### Features

- **Calendar**: Implement CalDAV discovery API with automatic calendar home resolution for multi-account setups
- **Calendar**: Enhance calendar management settings with mailbox role reassignment controls
- **Email**: Add signature rendering utilities with HTML-to-text conversion and sanitization

### Fixes

- **Auth**: Fix account session handling to update existing accounts instead of duplicating entries
- **Auth**: Fix logout redirects and unauthenticated home page rendering
- **Calendar**: Fix duplicate calendar edits and prevent double-save submissions in event modal
- **Calendar**: Remove stale calendar ID references in favor of CalDAV-discovered IDs
- **Contacts**: Improve RFC 9553 compliance for contact birthdays and address formatting
- **Email**: Fix email signature rendering for identity signatures
- **Folders**: Improve mailbox role management by clearing roles from all mailboxes before reassigning

## 1.4.3 (2026-03-19)

### Features

- **Auth**: Implement multi-account support with up to 5 simultaneous accounts and instant switching
- **Auth**: Add account switcher component with connection status, default account selection, and per-account logout
- **Auth**: Support multi-account OAuth and basic auth with per-account session persistence
- **Contacts**: Enhance contacts sidebar with collapsible sections, bulk operations, and address book grouping
- **Contacts**: Add contact import functionality and keyword filtering
- **Settings**: Add per-account encrypted settings storage with server-side sync support

### Fixes

- **UI**: Adjust popover alignment in sub-address helper component
- **Settings**: Improve error logging in settings sync functionality

## 1.4.2 (2026-03-19)

### Features

- **Calendar**: Add task list view for calendar tasks with task details and management
- **Calendar**: Add shared calendar grouping with visual separation in sidebar
- **Calendar**: Support double-click to create events and improve modal date handling
- **Contacts**: Add address book directories with drag-and-drop and editor picker
- **Email**: Add email attachment support in sendEmail functionality
- **Email**: Implement draft editing functionality across email components
- **Email**: Implement unwrapping of embedded message/rfc822 attachments with enhanced HTML body validation
- **Email**: Add email export/import localization keys for multiple languages
- **Contacts**: Update gender handling to use speakToAs structure

### Fixes

- **Email**: Resolve default sender to canonical identity on local-part login
- **Email**: Refactor overflow handling in EmailViewer to use hidden priorities and layout effects
- **Email**: Remove debugMode usage from EmailViewer component
- **Calendar**: Enhance IMIP invitation and cancellation handling for calendar events
- **Calendar**: Add time-based sorting for events in buildWeekSegments function
- **Dependencies**: Update dompurify to 3.3.3 and elliptic to 6.6.1, add undici override

## 1.4.1 (2026-03-18)

### Features

- **Security**: Add S/MIME certificate management with identity bindings, signer auto-import, unlock controls, and compose/viewer sign, encrypt, decrypt, and verification flows
- **Email**: Add TNEF (`winmail.dat`) parsing to extract message bodies and attachments from Outlook rich-text emails
- **Email**: Add archive organization modes for archiving directly or into year/month subfolders
- **Email**: Add an "Always Show Emails in Light Mode" preference to avoid dark-mode conversion issues
- **Email**: Apply the 12-hour or 24-hour time format preference consistently across calendar and email surfaces
- **Identity**: Add identity refresh behavior in the identity manager so server-side changes stay in sync after edits
- **UI**: Add configurable sidebar apps with custom icons plus inline or new-tab launch modes
- **Branding**: Add runtime branding options for custom favicon, sidebar logos, and login logos
- **Deployment**: Add configurable server listen address support via `HOSTNAME`, including IPv6 and dual-stack guidance

### Fixes

- **Calendar**: Improve all-day event handling
- **Calendar**: Validate and default persisted calendar view mode values
- **UI**: Use configured app names more consistently in metadata and login branding surfaces
- **Docker**: Correct `HOSTNAME` formatting in the Docker Compose example
- **Metadata**: Correct package author and container vendor metadata

## 1.3.0 (2026-03-16)

### Features

- **Calendar**: RSVP support for calendar invitations with trust assessment
- **Calendar**: iCal/webcal subscription support
- **Calendar**: Create, update, and delete calendar events
- **Calendar**: Enhanced EventModal with alert and recurrence labels, view/edit mode toggle
- **Email**: Iframe-based email rendering with smart dark mode support
- **Email**: Security tooltips, contact actions, and scroll improvements in email viewer
- **Email**: Improved message details and contact sidebar in email viewer
- **Email**: Move-to mailbox functionality in email viewer
- **Email**: Mobile bottom action bar with reply and email navigation
- **Email**: Auto-fetch full email content when an email is auto-selected
- **Email**: Unread filter functionality in mailbox sidebar
- **Email**: Empty folder functionality for junk and trash mailboxes with confirmation dialog
- **Files**: JMAP FileNode file storage backend and file settings
- **Files**: File preview support
- **Contacts**: Enhanced contacts management with sidebar and selection features
- **Contacts**: Import/export functionality in contacts settings
- **Contacts**: Improved contact group management with UID normalization
- **Settings**: Tab icons and grouping with improved file settings preview
- **Settings**: Extra-compact density option and font size scaling
- **Settings**: Logout button in settings
- **UI**: Sidebar resizing across calendar, contacts, and settings pages
- **UI**: Keyboard shortcuts button and show/hide toolbar labels option
- **UI**: Recursive depth calculation for mailbox tree structure
- **UI**: Mobile long-press context menu
- **i18n**: Expanded supported locales
- **API**: Enhanced configuration fetching with retry logic
- **License**: Updated to AGPL-3.0-only with NOTICE file for fork lineage

### Fixes

- **Calendar**: Correct all-day multi-day event rendering
- **Email**: Adjust text wrapping for email subject in EmailViewer and ThreadConversationView
- **Email**: Adjust email content area layout for better responsiveness
- **Email**: Sync identity stores and append signatures to outgoing emails (#15)
- **Contacts**: Handle non-string anniversary dates in contact detail
- **UI**: Fix nested button hydration error in sidebar mailbox tree
- **UI**: Update sidebar border styling for consistency across pages
- **UI**: Update avatar background color logic based on image source
- **UI**: Make density setting functional across entire UI

## 1.2.4 (2026-03-14)

### Features

- **Tags**: Show total and unread email counts next to each tag in the sidebar
- **Tags**: Instant tag count refresh after adding or removing a tag
- **Search**: Wildcard query functionality for enhanced search capabilities
- **Search**: Support OR conditions across multiple fields in email search
- **Search**: Improved search results display with pluralization and localization
- **Email**: Dropdown menus for actions in email viewer
- **Email**: Improved email list messages for clarity and localization
- **Email**: Enhanced unsubscribe banner with destructive color styling
- **Auth**: Centralized Stalwart credentials management
- **Login**: Configurable logo with light/dark mode support
- **Avatar**: Dev mode configuration for profile picture retrieval
- **DevOps**: Added `.env.dev.example` for development configuration

### Fixes

- **Email**: Prevent browser auth dialog when viewing emails with inline images
- **Login**: Optimize theme store usage with shallow comparison
- **Git**: Add local private data directory to `.gitignore`

## 1.2.3 (2026-03-13)

### Features

- **Calendar**: Hover functionality for calendar events with preview popover
- **Contacts**: Enhanced contact management and vCard support
- **Email**: Tagging system with color labels and drag-and-drop tag support
- **Email**: Multi-select with checkbox functionality and batch operations
- **Email**: Recipient popover for contact interaction
- **Email**: Inline search filters and folder icon picker
- **Email**: Sender favicon avatars with negative caching for performance
- **Email**: Print functionality for email content
- **Folders**: Folder management settings with CRUD, standard role assignment, and icon picker
- **Folders**: Subfolder creation and hierarchical navigation
- **Settings**: Settings synchronization with server (encrypted API endpoints)
- **Settings**: Toolbar position customization and mobile layout tabs
- **Settings**: Login page customization options
- **Account Security**: Stalwart account security management panel
- **OAuth2/OIDC**: OAuth-only login mode
- **UI**: Resizable columns, navigation rail overhaul, and drag-and-drop email organization
- **UI**: Toast notifications with enter/exit animations and progress bar
- **UI**: Responsive mobile layout with bottom tab bar and tablet support
- **i18n**: Added Dutch and Portuguese translations (now 8 languages)
- **Docker**: Publish only to GHCR, remove Docker Hub
- **DevOps**: Interactive setup script with dry-run option and JMAP server URL validation
- **Branding**: New Bulwark Webmail identity with logo assets and light/dark mode support

### Fixes

- **Sieve**: Use `onSuccessActivateScript` for sieve activation (#21)
- **Composer**: Fix trailing comma handling in recipient input
- **Email**: Fix print functionality for email content
- **Connection**: Connection loss handling with session recovery
- **Redirect**: Login redirect functionality with sessionStorage error handling

## 1.1.2 (2026-03-02)

### Fixes

- **Context menu**: Fix "Move to folder" submenu closing when scrolling the folder list or moving the mouse to the submenu (#19)
- **Move to folder**: Fix emails not actually moving on the server - JMAP response errors were silently ignored and shared account IDs were not resolved correctly
- **Dependencies**: Update tailwindcss, lucide-react, @tanstack/react-virtual, @typescript-eslint/\*, globals, @types/node

## 1.1.1 (2026-02-28)

### Fixes

- **Email viewer**: Show/hide details toggle now stays in place when expanded instead of jumping to the bottom of the details section (#18)
- **Email viewer**: Details toggle text is now properly translated (was hardcoded in English)
- **Instrumentation**: Resolve Edge Runtime warnings by splitting Node.js-only code into a separate module
- **Security**: Patch minimatch ReDoS vulnerability (CVE-2026-27903) - upgrade 9.0.6→9.0.9 and 3.1.3→3.1.5

## 1.1.0 (2026-02-28)

- Server-side version update check on startup (logs when a newer release is available)

## 1.0.2 (2026-02-27)

- Fix 4 CVEs in production Docker image (removed npm, upgraded Alpine packages)

## 1.0.1 (2026-02-26)

- Remove stale references, clean up README

## 1.0.0 (2026-02-25)

- Initial public release
