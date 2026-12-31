# WhatsApp templates

WhatsApp only lets a business start a conversation with a template that Meta
has approved. Until a template is approved and its id is set, the app skips
WhatsApp for that message and uses the next channel (SMS, email, or a task for
HR), so nothing is lost.

## How to add one

1. In Twilio: Content Template Builder, new template, type **Text**, language
   **English**, category **Utility**. Use the text below.
2. Submit it for WhatsApp approval.
3. Copy its id (`HX...`) into Vercel under the name in the table, for
   Production and Preview, and redeploy. `voice_invite` can also be set in the
   app under Outreach & Billing.
4. Send the first one to your own number and open both links in it.

| Message | Setting in Vercel | Sent when |
|---|---|---|
| `voice_invite` | `TWILIO_WA_TEMPLATE_VOICE_INVITE` | HR invites someone to the browser voice screening |
| `voice_screen_reminder` | `TWILIO_WA_TEMPLATE_VOICE_SCREEN_REMINDER` | They have not finished it (once) |
| `interview_invite` | `TWILIO_WA_TEMPLATE_INTERVIEW_INVITE` | HR invites someone to choose an interview time |
| `interview_confirmed` | `TWILIO_WA_TEMPLATE_INTERVIEW_CONFIRMED` | A time was booked or changed |
| `interview_reminder` | `TWILIO_WA_TEMPLATE_INTERVIEW_REMINDER` | Before the interview (once) |
| `interview_cancelled` | `TWILIO_WA_TEMPLATE_INTERVIEW_CANCELLED` | HR cancelled the interview |
| `auto_call_confirm` | `TWILIO_WA_TEMPLATE_AUTO_CALL_CONFIRM` | Someone applied on the website and automatic calls are on (once) |
| `offer_sent` | `TWILIO_WA_TEMPLATE_OFFER_SENT` | HR sends an offer, or sends it again with a new link |
| `onboarding_invite` | `TWILIO_WA_TEMPLATE_ONBOARDING_INVITE` | The candidate accepted the offer, or HR sends a new link |
| `onboarding_returned` | `TWILIO_WA_TEMPLATE_ONBOARDING_RETURNED` | HR returned a document and sends a new link |

`auto_call_confirm` is different: its link proves that the phone number belongs
to the applicant. Without an approved template it goes by SMS only, never by
email or as a task for HR.

The three offer messages hold only a private link: no salary, job or document.
The link is not kept in the message log or in a task for HR. If no channel
works, HR copies it from the screen or makes a new one.

## Texts

Keep the placeholders exactly as they are: the app fills them in by name. A
template may not start or end with a placeholder.

**voice_invite**

> Hi {{1}}, Assorted Staffing would like to invite you to a short voice
> screening for your job application. It takes about 10 minutes in your phone's
> browser. Please open your private link in a quiet place: {{2}} To stop these
> messages, open {{opt_out_url}} at any time.

**voice_screen_reminder**

> Hi {{1}}, your voice screening with Assorted Staffing is still open. It takes
> about 10 minutes: {{2}} Please finish it before {{3}}, Pakistan time. To stop
> these messages, open {{opt_out_url}} at any time.

**interview_invite**

> Hi {{1}}, Assorted Staffing would like to interview you for the job you
> applied for. Please choose a time that suits you within 7 days: {{2}} To stop
> these messages, open {{opt_out_url}} at any time.

**interview_confirmed**

> Hi {{1}}, your interview with Assorted Staffing is booked. To change or
> cancel it, open {{2}} before the interview. Time: {{3}}, Pakistan time. Where:
> {{4}}. To stop these messages, open {{opt_out_url}} at any time.

**interview_reminder**

> Hi {{1}}, a reminder of your interview with Assorted Staffing. To change or
> cancel it, open {{2}} before the interview. Time: {{3}}, Pakistan time. Where:
> {{4}}. To stop these messages, open {{opt_out_url}} at any time.

**interview_cancelled**

> Hi {{1}}, we are sorry, your interview with Assorted Staffing on {{2}},
> Pakistan time, is cancelled. Please do not travel for it. We will contact you
> about a new time. To stop these messages, open {{opt_out_url}} at any time.

**auto_call_confirm**

> Hi {{1}}, thank you for applying to Assorted Staffing. If you applied for a
> sales or customer support job, you can take a short AI phone screening. It
> takes about four minutes. Open this link to agree and start: {{2}} To stop
> these messages, open {{opt_out_url}} at any time.

**offer_sent**

> Hi {{1}}, you have a job offer from Assorted Staffing. Please read it and
> answer within 72 hours: {{2}} This link is private, please do not share it. To
> stop these messages, open {{opt_out_url}} at any time.

**onboarding_invite**

> Hi {{1}}, please send Assorted Staffing your joining documents through this
> private link within 14 days: {{2}} Please do not share the link. To stop these
> messages, open {{opt_out_url}} at any time.

**onboarding_returned**

> Hi {{1}}, some of your joining documents for Assorted Staffing need to be sent
> again. Please open your new private link to see which ones: {{2}} Your earlier
> link no longer works. To stop these messages, open {{opt_out_url}} at any time.

Not tested with a real WhatsApp sender yet, because no Twilio account is
connected. Sources: Twilio's
[rules for variables](https://www.twilio.com/docs/content/using-variables-with-content-api).
