# Ho Jayega

**Tell it the call you keep avoiding. It does the talking, in their language.**

Built for the Sarvam Year-End Hackathon, track: *Stop Procrastinating*.

## The problem

Everyone has a phone call they keep putting off: the plumber, the gas agency, the clinic. In a new city it is harder, because the person on the other end may not speak your language. So the call waits, and we say "ho jayega".

## What it does

1. You say or type what you need, in your own words. For example: *"Plumber ko bolo kal subah aaye, kitchen sink leak hai. 500 se zyada na le."*
2. Ho Jayega plans the call: who it is calling, what it must find out, and the limits it cannot cross.
3. It talks to the other person by voice, in their language. It says up front that it is an AI assistant calling for you.
4. You watch the conversation line by line, with each line translated into your language.
5. When the call ends, you get the result: what was agreed, the time, the price, and what you should do next. It also reads the result out to you.

The assistant does not make up facts about you. If it is asked for more than your limit allows, it asks once for something within the limit and does not agree to more.

## Sarvam products used

| Product | What it does here |
| --- | --- |
| **Saaras v4** (speech to text) | Hears your spoken request, and hears every reply from the other person during the call. |
| **Sarvam 105B** (chat) | Plans the call, decides each next line, translates each line for you, and writes the final result. |
| **Bulbul** (text to speech) | Speaks the assistant's lines in the other person's language, and reads the result back to you. |
| **Mayura** (translation) | Translates the other person's line for you when the chat model has not already done it. |

It works in 11 languages: Hindi, Marathi, Kannada, Tamil, Telugu, Bengali, Gujarati, Malayalam, Punjabi, Odia and English.

## How the call reaches the other person

Today the call opens as a link. The other person opens it on their phone, taps **Answer**, and talks to the assistant by voice. It listens, and stops listening when they go quiet, the way a call does.

It does not dial a phone number yet. That needs a verified phone number on Sarvam Voice Agents, which is the next step. The planning, talking and reporting code stays the same.

## Run it

You need Node 20 or newer and a Sarvam API key from [Indus](https://indus.sarvam.ai/key-management). There is nothing to install.

```bash
git clone https://github.com/nehaprasad-dev/ho-jayega.ai.git
cd ho-jayega.ai
cp .env.example .env      # then put your key in .env
npm run check             # calls each Sarvam API once to confirm your key works
npm start                 # open http://localhost:3000
```

To try it alone, press **Make the call**, then **Open** to answer the call in a second window.

To try it on a second phone, the page must be served over HTTPS, because phone browsers only allow the microphone on secure pages. Any tunnel works, for example `cloudflared tunnel --url http://localhost:3000`.

## How it is built

- `server.js`: one Node file with no dependencies. It holds the three steps (plan, talk, report) and the calls to Sarvam.
- `public/index.html`: where you give the task and watch the call.
- `public/call.html`: the call screen the other person sees.
- `scripts/check.js`: a quick test of your API key.

Calls are kept in memory and forgotten after two hours. A call ends by itself after 12 replies, so a stuck call cannot use up credits.

## Limits

- Each spoken reply can be up to about 25 seconds, because Saaras takes 30 seconds per request.
- Each turn makes three API calls (hear, think, speak), so there is a pause of a few seconds between turns.
- It has no memory between calls.

## Built by

Neha Prasad ([@nehaprasad-dev](https://github.com/nehaprasad-dev))
