# Cisco Live walkthrough

## Rehearse

Deploy the original greeting to both demo tenants, wire the two demo numbers, and call them. Check that a PROD run stops for approval and confirm who will approve on stage. Refresh the two Webex tokens. Have a recording of the before and after calls ready if the venue audio or network fails.

## Present

1. Open `demos/wxcc-flows-ci-cd/flows/order-status.flow.json` in VS Code. Change the outbound connection from `WelcomeMessage` to use `onTimeout` and push a demo branch. Open the PR and show the failed check. The message points to the activity connection and tells you which output to use.
2. Restore `default` and change the greeting from “Welcome to customer service” to “Welcome to order status.” Push the fix, show the green check, and merge.
3. Open the **Webex CC flow release** run. Show the commit and DEV publish result. Call DEV and hear the new greeting. While PROD is waiting for approval, call its demo number and hear the original greeting.
4. Approve PROD after the DEV call. Show the same commit in the PROD job summary, then call the PROD number and hear the new greeting.

## Restore the original prompt

Revert the prompt change in Git and run the same promotion. After the DEV call, approve PROD and check the original greeting on its demo number. Webex publishes a new version that restores the earlier behavior, and Git records which change was reverted.
