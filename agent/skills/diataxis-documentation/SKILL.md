---
name: diataxis-documentation
description: Create, reorganize, or maintain project documentation using Diátaxis, with required docs layout, roadmap/release notes, and C4-style Mermaid diagrams. Use whenever documenting a project or initializing its documentation.
license: MIT
---

# Diátaxis documentation

When documenting a project, organize content using the [Diátaxis framework](https://diataxis.fr/). Keep the four documentation types distinct:

- **Tutorials**: learning-oriented, guided lessons for beginners.
- **How-to guides**: task-oriented instructions for accomplishing a specific goal.
- **Reference**: accurate descriptions of APIs, configuration, commands, and other technical facts.
- **Explanation**: discussion that builds understanding of concepts, design, and decisions.

Do not mix types in one document when they have different purposes. Put each page in the matching category under the root `docs/` directory; use the existing project conventions where present, otherwise use `docs/tutorials/`, `docs/how-to-guides/`, `docs/reference/`, and `docs/explanation/`.

## Required structure and naming

- All documentation folders and documentation file names must be lowercase. Use lowercase names for directories and file stems; required root files are the explicit exceptions: `README.md`, `ROADMAP.md`, and `RELEASE_NOTES.md`.
- The project-root `README.md` must link to the documentation content, including the Diátaxis sections and the roadmap/release notes.
- `docs/ROADMAP.md` must list future work in sorted order and link each item to a detailed task document under `docs/tasks/`. Keep sorting consistent (alphabetical by task title unless the project already defines another clear order). Task file names must be lowercase.
- `docs/RELEASE_NOTES.md` must record changes in the order they occurred, oldest first. Add new entries at the end; do not reorder history.
- Keep links relative and verify they resolve after moving or renaming files.

## Initializing existing documentation

When setting up documentation for the first time, first inventory all existing documentation, README content, release information, git history, and tags. Reorganize every existing document into the appropriate Diátaxis category rather than merely adding a new structure. Preserve useful content and update inbound links, project-root README links, and references to moved files. Avoid duplicating content; split a document only when its content serves distinct Diátaxis purposes.

Seed `docs/RELEASE_NOTES.md` from the available git history and tags. Inspect tags and commits to establish release boundaries, dates, and user-facing changes; record entries chronologically and identify releases by their tags where possible. Do not invent details when history is unavailable or ambiguous: state the limitation and leave uncertain information clearly qualified.

Create or update the roadmap and task documents consistently: every roadmap item must link to its corresponding detailed task in `docs/tasks/`, and orphaned task pages should not be presented as roadmap items unless intentionally retained and explained.

## Diagrams

Use Mermaid diagrams in documentation when a diagram helps explain the system. Model architecture with C4 concepts (people, internal/external software systems, containers/components, boundaries, and labeled relationships). Mermaid's C4 syntax is limited; represent C4 diagrams as Mermaid `flowchart` diagrams rather than using Mermaid's C4 diagram type. Follow this style and adapt the elements/relationships to the project:

```mermaid
flowchart TB
    %% --- Style Classes (C4 Palette) ---
    classDef person fill:#08427B,stroke:#073B6E,color:#FFFFFF;
    classDef internalSystem fill:#1168BD,stroke:#0F5DAA,color:#FFFFFF;
    classDef externalSystem fill:#999999,stroke:#888888,color:#FFFFFF;
    classDef boundary fill:none,stroke:#444444,stroke-dasharray: 5 5,color:#444444;

    %% --- Elements ---
    User["<strong>User</strong><br/>[Person]<br/><br/>A customer of the bank"]:::person

    subgraph Enterprise_Boundary["Enterprise Boundary"]
        direction TB
        BankingSystem["<strong>Internet Banking System</strong><br/>[Software System]<br/><br/>Allows customers to view financial info"]:::internalSystem
    end

    MailSystem["<strong>E-mail System</strong><br/>[Software System: External]<br/><br/>Internal Microsoft Exchange email system"]:::externalSystem

    %% --- Relationships ---
    User -->|Uses| BankingSystem
    BankingSystem -->|Sends email using| MailSystem

    %% --- Apply Boundary Style ---
    class Enterprise_Boundary boundary;
```

Use valid Mermaid identifiers (for example, underscores in subgraph IDs), while keeping readable boundary labels. Do not add diagrams without enough project evidence to describe them accurately.

## Before finishing

Check that all folders and file names meet the lowercase rule, required root files exist, README links and roadmap task links resolve, roadmap items are sorted, release notes are chronological, and Mermaid diagrams render with valid syntax. Preserve project-specific instructions and avoid fabricating architecture or historical release details.
