; VerdictQA: JSX references, one per element at the opening tag name. Loaded for the javascript
; grammar and the tsx grammar (the plain typescript grammar has no JSX nodes). The indexer keeps
; PascalCase names only.

(jsx_opening_element
  name: (identifier) @name) @reference.jsx

(jsx_opening_element
  name: (member_expression
    property: (property_identifier) @name)) @reference.jsx

(jsx_self_closing_element
  name: (identifier) @name) @reference.jsx

(jsx_self_closing_element
  name: (member_expression
    property: (property_identifier) @name)) @reference.jsx
