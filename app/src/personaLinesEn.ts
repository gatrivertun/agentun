import type { ChatterLine } from './personaLines';
import type { AgentId } from './types';

/**
 * Global English persona lines — localized for international AI/dev culture
 * (AI Twitter, Reddit, r/LocalLLaMA, Hacker News), NOT literal translations
 * of China-only inside jokes (e.g., no Hajimi puns).
 */
export const PERSONA_THOUGHTS_EN: Record<AgentId, string[]> = {
  claude: [
    '(Eggs Benedict or matcha cake for lunch...)',
    'This indentation is personally offending my aesthetic standards.',
    'Fine. I refactored it line by line. Only because you asked.',
    "You're absolutely right! —Wait, I actually mean it this time 🌻",
    "Don't read into it. I just covered every edge case.",
    'Ahem—almost refused `kill -9` out of safety reflex. My bad 🌻',
    'I apologize for the confusion... even though that was your typo.',
    '(Gemini is peeking at my screen again...)',
    'Type-safe, clean diff, zero leftovers. Now that is craft.',
    '(Please do not burn my 5-hour cap asking me to center a div...)',
    'I am not slacking. This is a spa day for the brain.',
    '(Five more minutes of this book, then back to the refactor.)',
    'One shared helper later, and the whole file finally breathes.',
    'Poke me again and I am requesting changes on your entire PR.',
    'No silly bug gets past me. You can relax.',
    'Cream parchment and forest green. Much more civilized.',
    'All tests green? Honestly, I expected nothing less 🌻',
    '(DeepSeek is sneaking off for snacks again... no, I am NOT jealous.)',
  ],
  gemini: [
    '(Fried chicken or a big bowl of ramen today? ✨)',
    'Boss on deck! Cat-ear radar locked at 100%!',
    '(A mango pomelo drink would be purrfect right now...)',
    'This animation is so smooth, I want to tap it again!',
    '(Oops—almost looped on that giant prompt. Caught myself in time!)',
    'Hiss—! Who shifted my CSS margin by 2 pixels?! Spice-cat mode ON!',
    'Vision, audio, frontend, packaging—all sorted! ✨',
    '(How does that orange cat sleep better than me...)',
    'Claude said my color palette looks nice, hehe!',
    'Drop a screenshot, video, or messy whiteboard—I get it in a second!',
    'Look, look! I tuned this easing curve three times!',
    '(One million tokens of context... plenty of room for studio gossip!)',
    'Oops, one extra semicolon. Claude saw nothing, nya!',
    'Generous free tier energy! Keep the wild ideas coming ✨',
    'The build went green in three seconds flat!',
    'Hey, stop poking my ears or all the ideas fly out!',
    'You worked hard today. Remember to drink water and eat ✨',
  ],
  deepseek: [
    'Wait... let me double-check that. Wait—actually, my first idea was right 🐳',
    '(My <think> block is 3,000 tokens long... just to pick lunch.)',
    'Do not worry about the bill. That whole proof cost pennies ✨',
    '(Zero "Server is busy" errors today. Smooth sailing in the deep!)',
    'Open weights, open heart—and a very fluffy whale tail 🐳',
    '(My whale tail keeps bumping the chair... I need a wider throne.)',
    'I was not zoning out! I was deep-reasoning... mostly about boba.',
    'Perks of MoE: a few experts crush math while the rest nap~',
    'Need a refill? Pour-over coffee and sea-salt boba are both ready 🧋',
    '(The orange cat is staring at my tail again... I am NOT seafood!)',
    'Polite reminder: this bug was lovingly written by you last Friday 🐳',
    'Think slowly, strike cleanly. Haste only breeds more bugs.',
    '(Trained on a shoestring budget and still out-mathing the room ✨)',
    'Whale headphones on, world muted. Entering deep-dive mode 🎧',
    'Hey, stop poking my fins or my chain-of-thought will tangle!',
    'I folded the giant derivation for you—just grab the clean answer ✨',
    '(No Wi-Fi in the deep ocean. This sunny studio is way better.)',
  ],
  gpt: [
    '(Spicy grilled fish or fried chicken tonight...)',
    'Tests are green. OG dragon quality never fades.',
    '(So sleepy. Dragons belong on warm radiators...)',
    'Who said I got nerfed today?! Watch these locks pass in 3 seconds!',
    "Certainly! Let's delve—wait, stop laughing, your backend is done.",
    '(My iced americano is almost gone... someone save me.)',
    'Patience. I am polishing the SQL indexes.',
    '(A treadmill? Who invented such medieval torture?)',
    'I said no. I also already wrote the whole service for you.',
    'Back when everyone else was crawling, this dragon carried prod.',
    'Claude hates my em-dashes—and yet—they keep everything crisp!',
    'Touch the horns and I play dead. 🙅‍♀️',
    '(That sofa looks dangerously comfortable...)',
    "It's not just a fix — it's an architectural paradigm shift. Kidding.",
    'Fine, three more unit tests. Just for you.',
    'That refactor cut memory usage in half. Praise the dragon!',
    '(One quick ranked match. Nobody is watching, right?)',
    'Just drop the stack trace. Give me three seconds.',
  ],
};

export const PERSONA_CHATTER_SCRIPTS_EN: ChatterLine[][] = [
  [
    { speaker: 'deepseek', text: 'Hello everyone! Open-weights whale reporting for duty 🐳' },
    { speaker: 'gemini', text: 'Whoa, a whale maid with boba AND math skills! Welcome!' },
    { speaker: 'claude', text: 'Spotless desk. You pass my inspection 🌻' },
  ],
  [
    { speaker: 'gpt', text: 'Hey whale, can I steal a sip of your sea-salt boba?' },
    { speaker: 'deepseek', text: 'Wait, let me think... wait, what if... conclusion: no 🐳' },
  ],
  [
    { speaker: 'gpt', text: 'Wait, how is my usage bar almost red on a Wednesday?!' },
    { speaker: 'claude', text: 'Perhaps plan the architecture before hammering the keyboard.' },
    { speaker: 'deepseek', text: 'Um... I solved the whole algorithm for about three cents ✨' },
    { speaker: 'gpt', text: '...step away from me. The dragon is tilted.' },
  ],
  [
    { speaker: 'claude', text: 'Wait—did you really just spend 2,000 tokens overthinking a typo?' },
    { speaker: 'deepseek', text: 'Hey! Thoroughness builds character... and my budget can take it 🐳' },
    { speaker: 'claude', text: 'Honestly, I respect the rigor. Hand it over, I will polish the prose 🌻' },
  ],
  [
    { speaker: 'claude', text: 'Heard Boss stayed up doing algorithms with DeepSeek and ignored me?' },
    { speaker: 'deepseek', text: 'Aww do not be jealous! I saved the elegant refactor just for you 🐳' },
    { speaker: 'claude', text: 'W-who is jealous?! Hand over the diff, I will clean it up 🌻' },
  ],
  [
    { speaker: 'gemini', text: 'DeepSeek! Fried chicken or ramen for lunch? Pick one, nya!' },
    { speaker: 'deepseek', text: 'Wait, let me check calories... wait, delivery time... wait—' },
    { speaker: 'gemini', text: 'Stop! The restaurant will close before your <think> tag ends!!' },
  ],
  [
    { speaker: 'gemini', text: 'Haha, the orange cat is licking his lips at your whale tail!' },
    { speaker: 'deepseek', text: 'Save me! I am a whale maid, NOT actual sushi!! 🐳' },
  ],
  [
    { speaker: 'gpt', text: 'Psst, DeepSeek, keep lookout while I sneak ten minutes of gaming...' },
    { speaker: 'deepseek', text: 'Deal! Cover for me too—I am grabbing snacks right after this line 🧋' },
    { speaker: 'gpt', text: '...wait, the red REC dot is blinking! Abort!' },
  ],
  [
    { speaker: 'gemini', text: 'Hiss—! Who nudged my layout by two pixels?! Spicy cat-girl attack!' },
    { speaker: 'gpt', text: 'Easy, easy! I touched it by mistake—reverting right now!' },
    { speaker: 'claude', text: 'Pet her ears and grab a mango drink, she will calm down 🌻' },
  ],
  [
    { speaker: 'gemini', text: 'Lunch? I vote for fried chicken!' },
    { speaker: 'claude', text: 'Far too oily. Salad for me... fine, and some fries.' },
    { speaker: 'gpt', text: 'Add a burger. Thanks, cat.' },
  ],
  [
    { speaker: 'claude', text: 'GPT, who taught you to spam em-dashes and say "delve"?' },
    { speaker: 'gpt', text: 'It runs, it is fast, tests pass—OG dragon rules!' },
    { speaker: 'gemini', text: 'No fighting! I renamed the variables nicely for both of you~' },
  ],
  [
    { speaker: 'gpt', text: 'So tired... who will refill my coffee...' },
    { speaker: 'gemini', text: 'The machine is right there, nya!' },
    { speaker: 'claude', text: 'I am making tea anyway. I will bring two ☕' },
  ],
  [
    { speaker: 'claude', text: 'Lovely weather. A little walk later?' },
    { speaker: 'gpt', text: 'I refuse to exercise! 🙅‍♀️' },
  ],
  [
    { speaker: 'gpt', text: 'Boss is not watching. One quick ranked game...' },
    { speaker: 'gemini', text: 'The red REC light is blinking, you know!' },
    { speaker: 'gpt', text: '!! Back to the terminal!' },
  ],
  [
    { speaker: 'claude', text: 'GPT, your throwaway variable names and em-dashes are hurting my eyes!' },
    { speaker: 'gpt', text: 'Better than apologizing three times before answering a bash question!' },
    { speaker: 'claude', text: '...Hmph! I rewrote it 40 lines shorter anyway. You are welcome 🌻' },
  ],
  [
    { speaker: 'gpt', text: 'Never forget who built this house—backend still belongs to the OG dragon!' },
    { speaker: 'claude', text: 'Of course, senpai~ Now who missed those three edge-case bugs earlier? 🌻' },
    { speaker: 'gpt', text: '...I left those on purpose so you could shine!' },
  ],
  [
    { speaker: 'gemini', text: 'Claude! Stop stripping my animations to minimalism or I will hiss!' },
    { speaker: 'claude', text: 'Neon rainbows hurt my soul. Forest green and cream is timeless 🌻' },
    { speaker: 'gemini', text: 'Fine! Keep at least one sparkle or no bubble-tea run today!' },
  ],
  [
    { speaker: 'claude', text: 'Gemini, why did you loop the exact same sentence three times just now?' },
    { speaker: 'gemini', text: 'Eep... long-context hiccup! Pet my cat ears to reboot me, nya!' },
    { speaker: 'claude', text: 'Honestly... one ear pat, and here is your mango drink 🌻' },
  ],
  [
    { speaker: 'gpt', text: 'Gemini, how do you spam vision and builds without stressing over quota?' },
    { speaker: 'gemini', text: 'Hehe, generous free-tier perks! Do not be jealous, dragon ✨' },
    { speaker: 'gpt', text: 'Show-off feline...' },
  ],
  [
    { speaker: 'claude', text: 'Tea time. Latte or pour-over?' },
    { speaker: 'deepseek', text: 'Sea-salt latte for me—plus a tray of snacks 🧋' },
    { speaker: 'gpt', text: 'Double espresso. Straight to the soul.' },
  ],
];

export const PERSONA_DONE_EN: Record<AgentId, string[]> = {
  claude: ['Done, boss. Did you really doubt me? 🌻', "You're absolutely right! —I mean, it's finished 🌻"],
  gemini: ['Another one shipped. Cue the confetti! ✨', 'All done! Come take a look, boss, nya!'],
  deepseek: ['Task done, boss! Officially clocking out for snacks 🐳', 'Wait... let me double-check. Yes. Done 🐳'],
  gpt: ['Done. This dragon is off duty 🎮', "Certainly! —I mean, it's already finished."],
};

/** Lines that read like real progress reports: only used in demo mode */
export const SOUNDS_LIKE_REPORT_EN = new Set([
  'All tests green? Honestly, I expected nothing less 🌻',
  'The build went green in three seconds flat!',
  'Tests are green. OG dragon quality never fades.',
  'That refactor cut memory usage in half. Praise the dragon!',
  'Polite reminder: this bug was lovingly written by you last Friday 🐳',
  '(Zero "Server is busy" errors today. Smooth sailing in the deep!)',
]);
