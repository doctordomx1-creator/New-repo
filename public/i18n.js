// ER Moto UI language. Uses the device language: Bangla (bn) when the device is set to Bangla, English otherwise.
// Keys are the original UI strings. Values are [Bangla, English]. A missing key shows the key itself.
window.ERi18n = (() => {
  'use strict';
  const device = (navigator.language || navigator.userLanguage || 'en').toLowerCase();
  const lang = device.startsWith('bn') ? 'bn' : 'en';

  const D = {
    // auth
    'Login': ['লগইন', 'Log in'],
    'Notun Account': ['নতুন অ্যাকাউন্ট', 'New account'],
    'Tomar naam (display name)': ['তোমার নাম (ডিসপ্লে নাম)', 'Your name (display name)'],
    'jemon: Rahim Ahmed': ['যেমন: Rahim Ahmed', 'e.g. Rahim Ahmed'],
    'Username': ['ইউজারনেম', 'Username'],
    'a-z, 0-9, _ (jemon rahim_01)': ['a-z, 0-9, _ (যেমন rahim_01)', 'a-z, 0-9, _ (e.g. rahim_01)'],
    'Password': ['পাসওয়ার্ড', 'Password'],
    'kompokhe 6 character': ['কমপক্ষে ৬ অক্ষর', 'at least 6 characters'],
    'Secret passphrase (10+ character)': ['সিক্রেট পাসফ্রেজ (১০+ অক্ষর)', 'Secret passphrase (10+ characters)'],
    'jemon: moto-ride-2026': ['যেমন: moto-ride-2026', 'e.g. moto-ride-2026'],
    'Ei passphrase diye tomar message encrypted hoy. Bhule gele notun device e purono message kholbe na. Kauke dibe na, kothao likhe rakho.':
      ['এই পাসফ্রেজ দিয়ে তোমার মেসেজ এনক্রিপ্ট হয়। ভুলে গেলে নতুন ডিভাইসে পুরনো মেসেজ খুলবে না। কাউকে দেবে না, কোথাও লিখে রাখো।',
        'Your messages are encrypted with this passphrase. If you forget it, old messages cannot be opened on a new device. Do not share it; write it down somewhere safe.'],
    'Username ba password bhul': ['ইউজারনেম বা পাসওয়ার্ড ভুল', 'Wrong username or password'],
    'Ei username ta already ache, arekta din': ['এই ইউজারনেমটি আগে থেকেই আছে, আরেকটি দিন', 'This username is already taken, try another one'],
    'Internet connection check koro': ['ইন্টারনেট সংযোগ দেখুন', 'Check your internet connection'],
    'Kichu ekta vul hoyeche': ['কিছু একটা ভুল হয়েছে', 'Something went wrong'],
    'Username 3-20 character, shudhu a-z, 0-9 ar _': ['ইউজারনেম ৩-২০ অক্ষর, শুধু a-z, 0-9 ও _', 'Username must be 3-20 characters: a-z, 0-9 and _ only'],
    'Naam 1-40 character hote hobe': ['নাম ১-৪০ অক্ষর হতে হবে', 'Name must be 1-40 characters'],
    'Secret passphrase 10-64 character hote hobe (letter, number, symbol jeta khushi)':
      ['সিক্রেট পাসফ্রেজ ১০-৬৪ অক্ষর হতে হবে', 'Secret passphrase must be 10-64 characters'],
    'Password kompokhe 6 character hote hobe': ['পাসওয়ার্ড কমপক্ষে ৬ অক্ষর হতে হবে', 'Password must be at least 6 characters'],
    'Account toiri koro': ['অ্যাকাউন্ট তৈরি করুন', 'Create account'],
    'Opekkha koro...': ['অপেক্ষা করুন...', 'Please wait...'],
    'Account toiri hoyeche kintu login hocche na. Supabase Auth settings check koro.':
      ['অ্যাকাউন্ট তৈরি হয়েছে কিন্তু লগইন হচ্ছে না। Supabase Auth সেটিংস দেখুন।', 'Account created, but login failed. Check the Supabase Auth settings.'],
    'Bondhu ar pariwarer shathe real-time chat koro': ['বন্ধু ও পরিবারের সাথে রিয়েল-টাইম চ্যাট করুন', 'Real-time chat with friends and family'],
    'Profile paoa jay ni. Abar login koro.': ['প্রোফাইল পাওয়া যায়নি। আবার লগইন করুন।', 'Profile not found. Please log in again.'],
    'Logout': ['লগআউট', 'Log out'],
    // new layout
    'Messages': ['বার্তা', 'Messages'],
    'All': ['সব', 'All'],
    'Unread': ['আনরিড', 'Unread'],
    'Groups': ['গ্রুপ', 'Groups'],
    'Chats': ['চ্যাট', 'Chats'],
    'Profile': ['প্রোফাইল', 'Profile'],
    'Search chats': ['চ্যাট খুঁজুন', 'Search chats'],
    'Secret passphrase set koro': ['সিক্রেট পাসফ্রেজ সেট করুন', 'Set a secret passphrase'],
    'Passphrase diye message unlock koro': ['পাসফ্রেজ দিয়ে মেসেজ আনলক করুন', 'Enter your passphrase to unlock messages'],
    'Ei device e tomar chat key nai. Account er passphrase din.': ['এই ডিভাইসে তোমার চ্যাট কী নেই। অ্যাকাউন্টের পাসফ্রেজ দিন।', 'This device has no chat key yet. Enter your account passphrase.'],
    'Ei passphrase diye tomar message encrypted hobe. Bhule gele notun device e purono message kholbe na.':
      ['এই পাসফ্রেজ দিয়ে তোমার মেসেজ এনক্রিপ্ট হবে। ভুলে গেলে নতুন ডিভাইসে পুরনো মেসেজ খুলবে না।', 'Your messages will be encrypted with this passphrase. If you forget it, old messages cannot be opened on a new device.'],
    'Notun passphrase (10+ character)': ['নতুন পাসফ্রেজ (১০+ অক্ষর)', 'New passphrase (10+ characters)'],
    'Passphrase': ['পাসফ্রেজ', 'Passphrase'],
    'Passphrase save koro': ['পাসফ্রেজ সেভ করুন', 'Save passphrase'],
    'Unlock': ['আনলক', 'Unlock'],
    'Passphrase bhul. Abar chesta koro.': ['পাসফ্রেজ ভুল। আবার চেষ্টা করুন।', 'Wrong passphrase. Try again.'],
    'Secret passphrase 10-64 character hote hobe': ['সিক্রেট পাসফ্রেজ ১০-৬৪ অক্ষর হতে হবে', 'Secret passphrase must be 10-64 characters'],
    '10+ character': ['১০+ অক্ষর', '10+ characters'],

    // profile
    'Amar Profile': ['আমার প্রোফাইল', 'My profile'],
    'Photo change': ['ছবি বদলান', 'Change photo'],
    'Photo remove': ['ছবি সরান', 'Remove photo'],
    'Display name': ['ডিসপ্লে নাম', 'Display name'],
    'Bio': ['বায়ো', 'Bio'],
    'Nijer somporke kichu likho...': ['নিজের সম্পর্কে কিছু লিখুন...', 'Write something about yourself...'],
    'Username: @{u} (ei ta change kora jay na)': ['ইউজারনেম: @{u} (এটি বদলানো যায় না)', 'Username: @{u} (cannot be changed)'],
    'Profile update hoyeche ✔': ['প্রোফাইল আপডেট হয়েছে ✔', 'Profile updated ✔'],
    'Save': ['সেভ', 'Save'],
    'Profile': ['প্রোফাইল', 'Profile'],
    'Bio nai': ['বায়ো নেই', 'No bio'],
    'Joined: {d}': ['যোগ দিয়েছেন: {d}', 'Joined: {d}'],
    '● Online': ['● অনলাইন', '● Online'],
    '○ Offline': ['○ অফলাইন', '○ Offline'],
    'Message': ['মেসেজ', 'Message'],
    '● online': ['● অনলাইন', '● online'],
    '{n} jon member': ['{n} জন সদস্য', '{n} members'],
    '{n} jon member · {m} jon online': ['{n} জন সদস্য · {m} জন অনলাইন', '{n} members · {m} online'],
    ' (tumi)': [' (তুমি)', ' (you)'],

    // sidebar
    'Search user ba chat...': ['ব্যবহারকারী বা চ্যাট খুঁজুন...', 'Search people or chats...'],
    'Users': ['ব্যবহারকারী', 'People'],
    'Chat': ['চ্যাট', 'Chats'],
    'Kono user paoa jay ni': ['কোনো ব্যবহারকারী পাওয়া যায়নি', 'No people found'],
    'Kono chat nai': ['কোনো চ্যাট নেই', 'No chats found'],
    'Ekhono kono chat nai. Upore 👥 diye group toiri koro, othoba kauke search kore message pathao.':
      ['এখনো কোনো চ্যাট নেই। উপরের 👥 দিয়ে গ্রুপ তৈরি করো, অথবা কাউকে খুঁজে মেসেজ পাঠাও।', 'No chats yet. Create a group with 👥 above, or search for someone and send a message.'],
    'Notification chalu koro': ['নোটিফিকেশন চালু করুন', 'Turn on notifications'],
    'Notification on ache': ['নোটিফিকেশন চালু আছে', 'Notifications are on'],
    'Notification on ache ✔': ['নোটিফিকেশন চালু আছে ✔', 'Notifications are on ✔'],
    'Ei browser e notification support nai': ['এই ব্রাউজারে নোটিফিকেশন সাপোর্ট নেই', 'Notifications are not supported in this browser'],
    'Browser settings theke notification allow koro': ['ব্রাউজার সেটিংস থেকে নোটিফিকেশন অনুমতি দিন', 'Allow notifications in your browser settings'],
    'Amar profile': ['আমার প্রোফাইল', 'My profile'],
    'Group toiri koro': ['গ্রুপ তৈরি করুন', 'Create group'],
    'Profile edit': ['প্রোফাইল এডিট', 'Edit profile'],
    'Welcome, ': ['স্বাগতম, ', 'Welcome, '],
    'Kono chat select koro, othoba search kore notun bondhu khuje message pathao.':
      ['কোনো চ্যাট বেছে নিন, অথবা খুঁজে নতুন বন্ধুকে মেসেজ পাঠান।', 'Pick a chat, or search for a new friend to message.'],
    'Message nai': ['মেসেজ নেই', 'No messages'],
    'Tumi: ': ['তুমি: ', 'You: '],
    'Message delete kora hoyeche': ['মেসেজ মুছে ফেলা হয়েছে', 'Message deleted'],
    '📷 Photo': ['📷 ছবি', '📷 Photo'],
    '🎤 Voice message': ['🎤 ভয়েস মেসেজ', '🎤 Voice message'],
    '🎥 Video': ['🎥 ভিডিও', '🎥 Video'],
    'Photo': ['ছবি', 'Photo'],
    'Online': ['অনলাইন', 'Online'],
    'Offline': ['অফলাইন', 'Offline'],
    ' typing...': [' টাইপ করছে...', ' typing...'],
    'Aj': ['আজ', 'Today'],
    'Gotokal': ['গতকাল', 'Yesterday'],

    // chat
    'Message likho...': ['মেসেজ লিখুন...', 'Type a message...'],
    'Pathao': ['পাঠান', 'Send'],
    'Photo pathao': ['ছবি পাঠান', 'Send photo'],
    'Video pathao (max 25MB)': ['ভিডিও পাঠান (সর্বোচ্চ ২৫MB)', 'Send video (max 25 MB)'],
    'Emoji': ['ইমোজি', 'Emoji'],
    'Voice message (click chapo shuru, abar chapo pathate)': ['ভয়েস মেসেজ (চাপ দিয়ে শুরু, আবার চাপ দিয়ে পাঠান)', 'Voice message (tap to start, tap again to send)'],
    'Cancel': ['বাতিল', 'Cancel'],
    'Back': ['ফিরে যান', 'Back'],
    'Audio call': ['অডিও কল', 'Audio call'],
    'Video call': ['ভিডিও কল', 'Video call'],
    'Ei group ta delete (ei device theke chole jao)': ['এই গ্রুপ ডিলিট (এই ডিভাইস থেকে বের হও)', 'Delete this group (leave on this device)'],
    'Group delete hoyeche': ['গ্রুপ ডিলিট হয়েছে', 'Group deleted'],
    'Aro purono message dekho': ['আরও পুরনো মেসেজ দেখুন', 'Load older messages'],
    'Ekhono kono message nai. Hi bolo! 👋': ['এখনো কোনো মেসেজ নেই। হাই বলো! 👋', 'No messages yet. Say hi! 👋'],
    'Ei message ta delete kora hoyeche': ['এই মেসেজটি মুছে ফেলা হয়েছে', 'This message was deleted'],
    'Ei message ta delete korbe?': ['এই মেসেজটি মুছবে?', 'Delete this message?'],
    'Delete': ['মুছুন', 'Delete'],
    'Photo pathano hocche...': ['ছবি পাঠানো হচ্ছে...', 'Sending photo...'],
    'Video encrypt kore pathano hocche...': ['ভিডিও এনক্রিপ্ট করে পাঠানো হচ্ছে...', 'Encrypting and sending video...'],
    'Voice pathano hocche...': ['ভয়েস পাঠানো হচ্ছে...', 'Sending voice message...'],
    'Voice 10MB er beshi hobe na': ['ভয়েস ১০MB এর বেশি হবে না', 'Voice messages over 10 MB are not allowed'],
    'Voice pathano ba cancel koro age': ['আগে ভয়েস পাঠান বা বাতিল করুন', 'Send or cancel the voice message first'],
    'Ei browser e voice record support nai': ['এই ব্রাউজারে ভয়েস রেকর্ড সাপোর্ট নেই', 'Voice recording is not supported in this browser'],
    'Microphone permission din': ['মাইক্রোফোনের অনুমতি দিন', 'Please allow microphone access'],
    'Shudhu image pathano jay': ['শুধু ছবি পাঠানো যায়', 'Only images can be sent'],
    'Shudhu image file select koro': ['শুধু ছবির ফাইল বাছাই করুন', 'Please choose an image file'],
    'Image khub boro': ['ছবিটি অনেক বড়', 'The image is too large'],
    'Ei image ta pora jacche na': ['ছবিটি পড়া যাচ্ছে না', 'Could not read this image'],
    'Image process kora jacche na': ['ছবি প্রসেস করা যাচ্ছে না', 'Could not process the image'],
    'Shudhu video pathano jay': ['শুধু ভিডিও পাঠানো যায়', 'Only videos can be sent'],
    'Video 25MB er beshi hole na. Chhoto video pathao.': ['ভিডিও ২৫MB এর বেশি হলে চলবে না। ছোট ভিডিও পাঠান।', 'Videos over 25 MB are not allowed. Send a shorter video.'],
    'Video load hocche...': ['ভিডিও লোড হচ্ছে...', 'Loading video...'],
    '▶ Video dekho': ['▶ ভিডিও দেখুন', '▶ Watch video'],
    'Video load hocche na': ['ভিডিও লোড হচ্ছে না', 'Video could not be loaded'],
    'Ei chat ta purono (encrypted na). Notun chat shuru koro.':
      ['এই চ্যাটটি পুরনো (এনক্রিপ্টেড নয়)। নতুন চ্যাট শুরু করুন।', 'This is an old, unencrypted chat. Start a new chat.'],
    'Ei message ta ei device e kholte parchi na': ['এই মেসেজটি এই ডিভাইসে খুলতে পারছি না', 'This message cannot be opened on this device'],
    '"{c}" group theke tumi bairo hoye jabe. Ei device er chat data o mucha hobe. Continue?':
      ['"{c}" গ্রুপ থেকে তুমি বের হয়ে যাবে। এই ডিভাইসের চ্যাট ডেটাও মুছে যাবে। চালিয়ে যাবে?', '"{c}" will leave the group. Chat data on this device will also be erased. Continue?'],
    'Ekta call already cholche': ['একটি কল ইতিমধ্যে চলছে', 'A call is already in progress'],
    'Shudhu 1-to-1 chat e call kora jay': ['শুধু একের সাথে এক চ্যাটে কল করা যায়', 'Calls work in one-to-one chats only'],

    // group + people
    'Group naam': ['গ্রুপের নাম', 'Group name'],
    'jemon: Family, Office, Friends': ['যেমন: Family, Office, Friends', 'e.g. Family, Office, Friends'],
    'Member': ['সদস্য', 'Members'],
    'Member khuj (naam ba username)': ['সদস্য খুঁজুন (নাম বা ইউজারনেম)', 'Find members (name or username)'],
    'Group er naam din': ['গ্রুপের নাম দিন', 'Enter a group name'],
    'Antot 1 jon member select koro': ['অন্তত ১ জন সদস্য বাছাই করুন', 'Select at least 1 member'],
    'Notun Group': ['নতুন গ্রুপ', 'New group'],
    'Remove': ['সরান', 'Remove'],
    'Bondho koro': ['বন্ধ করুন', 'Close'],

    // calls
    'Calling...': ['কল করা হচ্ছে...', 'Calling...'],
    'Connecting...': ['সংযুক্ত হচ্ছে...', 'Connecting...'],
    'Connected': ['সংযুক্ত', 'Connected'],
    'Incoming audio call': ['অডিও কল আসছে', 'Incoming audio call'],
    'Incoming video call': ['ভিডিও কল আসছে', 'Incoming video call'],
    'Network slow... abar connect hocche': ['নেটওয়ার্ক ধীর... আবার সংযোগ হচ্ছে', 'Weak network... reconnecting'],
    'Call server e connect hocche na': ['কল সার্ভারে সংযোগ হচ্ছে না', 'Could not reach the call server'],
    'Ei chat er secure key nai': ['এই চ্যাটের সিকিউর কী নেই', 'No secure key for this chat'],
    'Mic/camera permission din (phone Settings e ER Moto er permission on koro)':
      ['মাইক/ক্যামেরার অনুমতি দিন (ফোনের Settings-এ ER Moto-এর অনুমতি চালু করুন)', 'Allow microphone/camera access (turn on ER Moto permissions in phone Settings)'],
    'Mic/camera paoa jay ni': ['মাইক/ক্যামেরা পাওয়া যায়নি', 'Microphone/camera not found'],
    'Call ta shuru hocche na': ['কল শুরু হচ্ছে না', 'Could not start the call'],
    'Mic on/off': ['মাইক চালু/বন্ধ', 'Mic on/off'],
    'Camera on/off': ['ক্যামেরা চালু/বন্ধ', 'Camera on/off'],
    'Receive': ['ধরুন', 'Answer'],
    'Decline': ['প্রত্যাখ্যান', 'Decline'],
    'Cut': ['কেটে দিন', 'End call'],
    '📞 Audio call · {d}': ['📞 অডিও কল · {d}', '📞 Audio call · {d}'],
    '📞 Video call · {d}': ['📞 ভিডিও কল · {d}', '📞 Video call · {d}'],
    '📵 Audio call declined': ['📵 অডিও কল প্রত্যাখ্যাত', '📵 Audio call declined'],
    '📵 Video call declined': ['📵 ভিডিও কল প্রত্যাখ্যাত', '📵 Video call declined'],
    '📵 Audio call busy': ['📵 অডিও কল ব্যস্ত ছিল', '📵 Audio call – line busy'],
    '📵 Video call busy': ['📵 ভিডিও কল ব্যস্ত ছিল', '📵 Video call – line busy'],
    '📵 Missed audio call': ['📵 মিসড অডিও কল', '📵 Missed audio call'],
    '📵 Missed video call': ['📵 মিসড ভিডিও কল', '📵 Missed video call'],

    // misc
    'Connection nai, abar connect hocche...': ['সংযোগ নেই, আবার সংযোগ হচ্ছে...', 'No connection, reconnecting...'],
    'Friend': ['বন্ধু', 'Friend'],
    'Oi user ekhono secure hoy nai. Tar login kora dorkar.':
      ['ওই ব্যবহারকারী এখনো সিকিউর নয়। তাকে একবার লগইন করতে হবে।', 'This person is not set up for secure chat yet. They need to log in once.'],
    'Tomar secure key nai. Logout kore abar login koro.': ['তোমার সিকিউর কী নেই। লগআউট করে আবার লগইন করো।', 'You have no secure key. Log out and log in again.'],
    '{names} ekhono secure hoy nai. Tar login kora dorkar.': ['{names} এখনো সিকিউর নয়। তাদের একবার লগইন করতে হবে।', '{names} not set up for secure chat yet. They need to log in once.'],
  };

  function t(key, vars) {
    const e = D[key];
    let s = e ? e[lang === 'bn' ? 0 : 1] : key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
    return s;
  }

  document.documentElement.lang = lang === 'bn' ? 'bn' : 'en';
  return { lang, t, keys: Object.keys(D) };
})();
