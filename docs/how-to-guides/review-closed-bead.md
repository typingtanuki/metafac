# Review an implementation against a closed bead

Use the **Review closed feature bead** workflow to compare the current checkout with a completed Beads issue and create follow-up issues for implementation gaps. The workflow does not edit source files or change the selected closed bead.

## Procedure

1. Run `pnpm start` from the factory checkout.
2. Choose **Review closed feature bead**, inspect its steps, and continue.
3. Enter the target repository path. It must have a working Beads workspace and at least one closed issue.
4. Select the closed bead to review, then choose a pi model.
5. The model inspects the current checkout, including working-tree changes, against the bead's description, acceptance criteria, and design.
6. If it finds gaps, the workflow previews the findings and asks for explicit approval before creating any follow-up beads. Approving creates one open `bug` bead per distinct finding, linked to the selected bead with `discovered-from`; declining creates none. If it finds no gaps, no approval prompt or bead creation occurs.

The review session is limited to read-only repository tools. Findings must parse as a complete, valid response and receive explicit operator approval before any issue is created. If creating multiple issues fails partway through, the run history records the IDs already created. Exact retries use stable external references; when a finding's wording changes, the workflow shows existing findings linked to the same bead and asks whether to reuse one or create a new issue. Review those choices carefully to avoid duplicates.

Cancel an Inquirer prompt with Ctrl+C. No Git commit or Beads sync is run by this workflow.
