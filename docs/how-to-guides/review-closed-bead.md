# Review an implementation against a closed bead

**Use this guide when:** checking whether a repository checkout satisfies a completed Beads issue and, if needed, filing follow-up bugs.

## Run the workflow

1. From the factory checkout, run `pnpm start`.
2. Choose **Review closed feature bead**, inspect the previewed steps, and continue.
3. Enter the target repository. It needs a working Beads workspace and at least one closed issue.
4. Select the closed bead and a reviewer model.
5. The reviewer checks the current checkout—including working-tree changes—against the bead's description, acceptance criteria, and design.
6. If there are findings, review the preview and explicitly approve or decline creating follow-up beads. Approval creates one open `bug` bead per distinct finding, linked to the source with `discovered-from`; declining creates none.

No findings means there is no approval prompt and no bead creation.

## Safety and recovery

The reviewer session has read-only repository tools. It does not edit source files, change the selected closed bead, commit, or sync Beads. Findings must parse as a complete response and receive explicit approval before any issue is created.

If creating multiple findings fails partway through, run history checkpoints created IDs. Exact retries use stable external references. If wording changed, the workflow shows existing linked findings and asks whether to reuse one or create a new bead; inspect those choices to avoid duplicates.

Cancel an Inquirer prompt with Ctrl+C. Do not assume an interrupted review created nothing—inspect run history and the target Beads workspace first.
