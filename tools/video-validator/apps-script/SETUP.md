# Video Spec Validator: shared spec list setup

One-time setup, about 5 minutes, done in the **project Gmail** (platformsolutionsadopshorizon@gmail.com).

1. **Create the Sheet.** In Google Drive, create a new Google Sheet named `Video Spec Validator - Publisher Specs`.
2. **Open Apps Script.** In the Sheet, go to **Extensions > Apps Script**. Delete everything in `Code.gs` and paste in the full contents of `Code.gs` from this folder. Click **Save**.
3. **Set the team key.** Click the gear (**Project Settings**). Under **Script Properties**, click **Add script property**:
   - Property: `TEAM_KEY`
   - Value: the key you'll give the team (anything you choose). Click **Save script properties**.
4. **Build the Sheet.** Back in the editor, pick `setup` in the function menu and click **Run**. Approve the permissions prompt (it's your own script). This creates the **Specs** tab (Hulu, FEP/Roku, and the publisher list marked "Needs specs") and the **History** tab.
5. **Deploy.** Click **Deploy > New deployment**. Gear icon > **Web app**.
   - Description: `Spec list v1`
   - Execute as: **Me**
   - Who has access: **Anyone**
   Click **Deploy** and copy the **Web app URL** (ends in `/exec`).
6. **Connect the page.** Send the Web app URL to Brian (or paste it into `DEFAULT_SPEC_API` at the top of `app.js`) and push.

## Day to day
- **Remove a publisher:** delete its row in the Specs tab. It's gone from the site on the next page load.
- **See who changed what:** the History tab has every save, with name, date and the full spec.
- **Roll back:** copy the values from an older History row back into the Specs row.
- **Change the team key:** edit `TEAM_KEY` in Script Properties. Everyone enters the new key on their next save.
- **After editing `Code.gs`:** Deploy > Manage deployments > edit the existing deployment > Version: New version. This keeps the same URL.
