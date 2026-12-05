# EJS variables

`views/app.ejs` receives these room-owner locals when `/app` is rendered:

| Variable | Type | Description |
| --- | --- | --- |
| `ownerName` | string | Display name saved when the room was created. It is an empty string if no valid room access is present; older rooms default to `Collaborator`. |
| `isOwner` | boolean | Whether the visitor's access key grants the `owner` role. |
| `ownerRole` | string | The room owner's role, `owner`, when valid room access is present; otherwise an empty string. |

The template exposes these values as `data-owner-name`, `data-is-owner`, and `data-owner-role` attributes on `<body>`. EJS receives room values when the request includes a valid room key; client-side navigation (including keys held in local storage) refreshes the attributes from the authorized room response.
