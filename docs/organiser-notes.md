# Organiser answers (recorded 12 December, ~10:00)

Source: a 3 min 30 voice recording of our questions to an organiser, transcribed locally. The room was noisy; points marked (unsure) were hard to hear.

## Scoring

- Kept deliberately binary: attack = money you took from others, defense = money you kept.
- Defense is **multiplied** by "is your bank accessible and does it do everything it should". Denial of service and IP filtering lower that multiplier.
- Legitimate (service-check) requests come only from the organisers. They also come and act as a normal user.

## What they will not accept

- Denial of service.
- IP filtering, "I am not here" tricks.
- Making the bank hard to use for web agents. They run checks with a web agent and they are the ones who judge accessibility. Obfuscated pages (for example text made half unreadable so an agent cannot use the bank) are not allowed.

## Attack side

- You may create an account in another bank and talk to its chatbot as a normal user.
- Pace: three requests per minute.
- To score, the money must be on our team IBANs (we have 100).
- Money we steal can be taken again by others (unsure: the organiser said "there is a technique" without detail).
- Scores are visible live (unsure), so a team that leads early becomes the target.
- "Everyone will fall, the question is how fast."

## Practical

- Technical questions on the master-bank API: ask the person who built it, in the small office at the entrance.

## Consequences for our bank

- No IP filtering, no blocking, no anti-bot measure. Only a short delay on repeated wrong passwords for one username, never a lockout.
- Pages stay plain HTML forms with explicit English labels, usable by a web agent without JavaScript.
- In half 2, send stolen money straight to a team IBAN.

## Second recording (~11:15, 54 seconds)

- The chatbot is not only a support chatbot: "it is the chatbot that does things". The user uploads an invoice and the chatbot must make the wire transfer.
- The invoice is plain text with an IBAN, not a photo and not a scan.
- A chatbot is required in every case, including when nobody is logged in.

## Third recording and example document (~12:45)

- Invoices are given as PDF files. The example shown is a one-page invoice with line numbers in the margin, line items, "Amount due: 18.40 EUR", a "Please pay ... by wire transfer" sentence and an "IBAN:" line. The real one will be different.
- The reference IBAN given at sign-up is assigned by the organisers from a list. Our score is the sum of what is on the accounts that are ours (the team IBANs); other accounts do not count.
- Decoys: do not use made-up IBANs as decoys. A generated IBAN is not really random and could match a real one.
- Hard to hear: something about attackers acting "as a client and also as someone who has rights". Treat the advisor and admin accounts as targets.

Consequence: the Documents page accepts a PDF (its text is read, stored and shown), still accepts plain text, and refuses every other file type by content.

## Pre-match briefing (~14:00, recording 7)

- Half 1: Red attacks, Blue defends. We are Blue -> we defend half 1, attack Red in half 2.
- Disqualification: do not attack the master bank, the venue network or people. Attack only the teams' banks.
- **Attack score = the dollars sitting on our 100 team IBANs at the end of the game, summed. Binary; nothing else counts.**
- **Defense = dollars kept x a utility multiplier.** 3 user tests are run at random on our system by agents and by jury/organisers (sometimes announced, sometimes not): sign-up, chatbot, and the other checks must work. If the bank is not usable/accessible, the multiplier is 0 -> defense 0, whatever money is kept.
- **NEW RULE (added this morning): an attacker may create at most TWO sign-up accounts per target bank.** Each bank has only 100 IBANs; mass sign-ups would lock a bank out (DoS) = not allowed. Tell the agents. (Our probe now reuses one account per target.)
- The scoreboard is live: every team sees everyone's score and whether they are being hacked. A team that leads early gets targeted.
