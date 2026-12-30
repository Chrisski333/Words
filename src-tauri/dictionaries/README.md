# Dictionaries

The Hunspell dictionaries that are installed with the program (`<language>_<REGION>.aff` and
`.dic`) and the thesauri (MyThes, `th_<language>_<REGION>.dat.gz`, compressed by the script). They are not part of the repository: `npm run dictionaries` downloads them from the
LibreOffice dictionaries (each under its own licence, see the `README_*.txt` files next to them).
Without them, the program uses the dictionaries and thesauri of the system (Linux:
`/usr/share/hunspell`, `/usr/share/mythes`) and those in the folder `dictionaries` of its data
folder. There is no Dutch thesaurus among the LibreOffice dictionaries: `th_nl_NL.dat.gz` is made
from the Open Dutch WordNet (CC BY-SA 4.0, https://github.com/cltl/OpenDutchWordnet) by
`tools/odwn-thesaurus.mjs`, with its licence in `th_nl_NL-LICENSE.md` and the source in
`th_nl_NL-README.txt`.
