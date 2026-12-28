# Dictionaries

The Hunspell dictionaries that are installed with the program (`<language>_<REGION>.aff` and
`.dic`). They are not part of the repository: `npm run dictionaries` downloads them from the
LibreOffice dictionaries (each under its own licence, see the `README_*.txt` files next to them).
Without them, the program uses the dictionaries of the system (Linux) and those in the folder
`dictionaries` of its data folder.
