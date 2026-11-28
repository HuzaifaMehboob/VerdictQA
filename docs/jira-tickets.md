# Demo app tickets (Jira project `PD`)

Paste each ticket into Jira as a **Story**. Put the summary in the title. In the
description, add an **"Acceptance criteria"** heading (or a line that says
`Acceptance criteria:`) followed by a bullet list. That is the layout
`qa ticket` looks for.

---

## PD-1 · Add item

As a visitor, I want to add an item to the list so I can keep track of it.

### Acceptance criteria

- Given I type a name and press Add, the item appears at the top of the list
- Given the input is empty or only spaces, the Add button is disabled
- Given I added an item, the input is cleared and keeps focus
- Given I reload the page, the items I added are still there

## PD-2 · Delete item with confirmation

As a visitor, I want to delete an item, with a confirmation step so I don't remove one by accident.

### Acceptance criteria

- Given I press Delete on an item, a dialog asks "Delete item?" and shows the item's name
- Given the dialog is open and I press Cancel, the dialog closes and the item is still in the list
- Given the dialog is open and I press Escape, the dialog closes and the item is still in the list
- Given the dialog is open and I press Delete, the dialog closes and the item is removed from the list

## PD-3 · Empty state

As a first-time visitor, I want to see a helpful message when the list is empty.

### Acceptance criteria

- Given there are no items, the text "No items yet. Add your first one above." is shown
- Given I add an item, the empty message is hidden
- Given I delete the last item, the empty message is shown again

## PD-4 · Reject invalid names

As a visitor, I want the app to stop me from adding duplicate or overly long items.

### Acceptance criteria

- Given an item "Milk" exists and I add "milk", I see the error "“milk” is already in the list." and no item is added
- Given I add `"  Bread   rolls  "` (extra spaces), the item is saved as "Bread rolls"
- Given the input already has 60 characters, I cannot type more
- Given an error is showing and I type in the input, the error disappears

## PD-5 · Mark item as done

As a visitor, I want to tick items off without deleting them.

### Acceptance criteria

- Given I tick an item's checkbox, its name is shown with a line through it
- Given an item is ticked and I untick it, the line through it is removed
- Given there are 3 items and 1 is ticked, the counter reads "3 items, 2 open"
- Given I reload the page, ticked items stay ticked
