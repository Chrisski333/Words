// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Irregular forms for the thesaurus: the forms that the affix rules of the dictionaries cannot
// trace back to their base form (German strong verbs, English irregular verbs, plurals and
// comparisons). Each entry: "base:form,form,…".

use std::collections::HashMap;
use std::sync::OnceLock;

const DE: &str = "backen:buk,büke,gebacken;befehlen:befahl,beföhle,befohlen,befiehlt,befiehl;beginnen:begann,begänne,begonnen;\
beißen:biss,bisse,gebissen;bergen:barg,bärge,geborgen,birgt;bersten:barst,geborsten,birst;betrügen:betrog,betröge,betrogen;\
bewegen:bewog,bewogen;biegen:bog,böge,gebogen;bieten:bot,böte,geboten;binden:band,bände,gebunden;bitten:bat,bäte,gebeten;\
blasen:blies,geblasen,bläst;bleiben:blieb,bliebe,geblieben;braten:briet,gebraten,brät;brechen:brach,bräche,gebrochen,bricht,brich;\
brennen:brannte,gebrannt;bringen:brachte,brächte,gebracht;denken:dachte,dächte,gedacht;dringen:drang,dränge,gedrungen;\
dürfen:darf,darfst,durfte,dürfte,gedurft;empfangen:empfing,empfinge,empfängt;empfehlen:empfahl,empfähle,empfohlen,empfiehlt;\
empfinden:empfand,empfände,empfunden;erlöschen:erlosch,erloschen,erlischt;erschrecken:erschrak,erschrocken,erschrickt;\
essen:aß,äße,gegessen,isst,iss;fahren:fuhr,führe,gefahren,fährt,fährst;fallen:fiel,fiele,gefallen,fällt,fällst;fangen:fing,finge,gefangen,fängt;\
fechten:focht,gefochten,ficht;finden:fand,fände,gefunden;fliegen:flog,flöge,geflogen;fliehen:floh,flöhe,geflohen;fließen:floss,flösse,geflossen;\
fressen:fraß,fräße,gefressen,frisst;frieren:fror,fröre,gefroren;gebären:gebar,gebäre,geboren;geben:gab,gäbe,gegeben,gibt,gibst,gib;\
gedeihen:gedieh,gediehen;gehen:ging,ginge,gegangen,gingen,gingst;gelingen:gelang,gelänge,gelungen;gelten:galt,gälte,gegolten,gilt;\
genesen:genas,genesen;genießen:genoss,genösse,genossen;geschehen:geschah,geschähe,geschieht;gewinnen:gewann,gewänne,gewonnen;\
gießen:goss,gösse,gegossen;gleichen:glich,gliche,geglichen;gleiten:glitt,glitte,geglitten;graben:grub,grübe,gegraben,gräbt;\
greifen:griff,griffe,gegriffen;haben:hat,hast,hatte,hattest,hatten,hätte,gehabt;halten:hielt,hielte,gehalten,hält,hältst;\
hängen:hing,hinge,gehangen;heben:hob,höbe,gehoben;heißen:hieß,hieße,geheißen;helfen:half,hälfe,hülfe,geholfen,hilft,hilf;\
kennen:kannte,gekannt;klingen:klang,klänge,geklungen;kneifen:kniff,gekniffen;kommen:kam,käme,kamen,gekommen;können:kann,kannst,konnte,könnte,gekonnt;\
kriechen:kroch,kröche,gekrochen;laden:lud,lüde,geladen,lädt;lassen:ließ,ließe,gelassen,lässt;laufen:lief,liefe,gelaufen,läuft,läufst;\
leiden:litt,litte,gelitten;leihen:lieh,liehe,geliehen;lesen:las,läse,gelesen,liest;liegen:lag,läge,gelegen;lügen:log,löge,gelogen;\
meiden:mied,gemieden;messen:maß,mäße,gemessen,misst;misslingen:misslang,misslungen;mögen:mag,magst,mochte,möchte,gemocht;\
müssen:muss,musst,musste,müsste,gemusst;nehmen:nahm,nähme,genommen,nimmt,nimmst,nimm;nennen:nannte,genannt;pfeifen:pfiff,gepfiffen;\
preisen:pries,gepriesen;quellen:quoll,gequollen,quillt;raten:riet,riete,geraten,rät;reiben:rieb,gerieben;reißen:riss,risse,gerissen;\
reiten:ritt,ritte,geritten;rennen:rannte,gerannt;riechen:roch,röche,gerochen;ringen:rang,gerungen;rufen:rief,riefe,gerufen;\
saufen:soff,gesoffen,säuft;schaffen:schuf,schüfe,geschaffen;scheiden:schied,geschieden;scheinen:schien,schiene,geschienen;\
schieben:schob,schöbe,geschoben;schießen:schoss,schösse,geschossen;schlafen:schlief,schliefe,geschlafen,schläft;\
schlagen:schlug,schlüge,geschlagen,schlägt;schleichen:schlich,geschlichen;schleifen:schliff,geschliffen;schließen:schloss,schlösse,geschlossen;\
schlingen:schlang,geschlungen;schmeißen:schmiss,geschmissen;schmelzen:schmolz,geschmolzen,schmilzt;schneiden:schnitt,schnitte,geschnitten;\
schreiben:schrieb,schriebe,geschrieben;schreien:schrie,geschrien;schreiten:schritt,geschritten;schweigen:schwieg,schwiege,geschwiegen;\
schwellen:schwoll,geschwollen,schwillt;schwimmen:schwamm,schwämme,geschwommen;schwinden:schwand,geschwunden;schwingen:schwang,geschwungen;\
schwören:schwor,geschworen;sehen:sah,sähe,gesehen,sieht,siehst,sieh;sein:bin,bist,ist,sind,seid,war,warst,waren,wart,wäre,wären,gewesen,sei;\
senden:sandte,gesandt;singen:sang,sänge,gesungen;sinken:sank,sänke,gesunken;sinnen:sann,gesonnen;sitzen:saß,säße,gesessen;\
sollen:soll,sollst,sollte,gesollt;spinnen:spann,gesponnen;sprechen:sprach,spräche,gesprochen,spricht,sprichst,sprich;\
springen:sprang,spränge,gesprungen;stechen:stach,gestochen,sticht;stehen:stand,stände,stünde,gestanden;stehlen:stahl,gestohlen,stiehlt;\
steigen:stieg,stiege,gestiegen;sterben:starb,stürbe,gestorben,stirbt;stinken:stank,gestunken;stoßen:stieß,gestoßen,stößt;\
streichen:strich,gestrichen;streiten:stritt,gestritten;tragen:trug,trüge,getragen,trägt,trägst;treffen:traf,träfe,getroffen,trifft,triffst;\
treiben:trieb,getrieben;treten:trat,träte,getreten,tritt,trittst;trinken:trank,tränke,getrunken;trügen:trog,getrogen;tun:tat,täte,getan;\
verderben:verdarb,verdorben,verdirbt;verdrießen:verdross,verdrossen;vergessen:vergaß,vergäße,vergessen,vergisst;verlieren:verlor,verlöre,verloren;\
verschwinden:verschwand,verschwunden;verzeihen:verzieh,verziehen;wachsen:wuchs,wüchse,gewachsen,wächst;waschen:wusch,gewaschen,wäscht;\
weben:wob,gewoben;weichen:wich,gewichen;weisen:wies,gewiesen;wenden:wandte,gewandt;werben:warb,geworben,wirbt;werden:wird,wirst,wurde,wurden,würde,würden,geworden;\
werfen:warf,würfe,geworfen,wirft,wirfst;wiegen:wog,gewogen;winden:wand,gewunden;wissen:weiß,weißt,wusste,wüsste,gewusst;\
wollen:will,willst,wollte,gewollt;ziehen:zog,zöge,gezogen;zwingen:zwang,zwänge,gezwungen;\
gut:besser,beste,besten,bester,bestes;viel:mehr,meiste,meisten;hoch:höher,höchste,hohe,hohen,hoher,hohes;nah:näher,nächste;gern:lieber,liebste";

const EN: &str = "arise:arose,arisen;awake:awoke,awoken;be:am,is,are,was,were,been,being;bear:bore,borne;beat:beaten;become:became;\
begin:began,begun;bend:bent;bind:bound;bite:bit,bitten;bleed:bled;blow:blew,blown;break:broke,broken;breed:bred;\
bring:brought;build:built;burn:burnt;buy:bought;catch:caught;choose:chose,chosen;cling:clung;come:came;creep:crept;deal:dealt;\
dig:dug;do:did,done,does;draw:drew,drawn;dream:dreamt;drink:drank,drunk;drive:drove,driven;eat:ate,eaten;fall:fell,fallen;feed:fed;\
feel:felt;fight:fought;find:found;flee:fled;fling:flung;fly:flew,flown,flies;forbid:forbade,forbidden;forget:forgot,forgotten;\
forgive:forgave,forgiven;freeze:froze,frozen;get:got,gotten;give:gave,given;go:went,gone,goes;grind:ground;grow:grew,grown;\
hang:hung;have:has,had;hear:heard;hide:hid,hidden;hold:held;keep:kept;kneel:knelt;know:knew,known;lay:laid;lead:led;lean:leant;\
leap:leapt;learn:learnt;leave:left;lend:lent;lie:lay,lain;light:lit;lose:lost;make:made;mean:meant;meet:met;pay:paid;prove:proven;\
ride:rode,ridden;ring:rang,rung;rise:rose,risen;run:ran;say:said;see:saw,seen;seek:sought;sell:sold;send:sent;sew:sewn;shake:shook,shaken;\
shine:shone;shoot:shot;show:shown;shrink:shrank,shrunk;sing:sang,sung;sink:sank,sunk;sit:sat;sleep:slept;slide:slid;sling:slung;\
smell:smelt;speak:spoke,spoken;speed:sped;spell:spelt;spend:spent;spin:spun;spit:spat;spoil:spoilt;spring:sprang,sprung;stand:stood;\
steal:stole,stolen;stick:stuck;sting:stung;stink:stank,stunk;stride:strode,stridden;strike:struck,stricken;string:strung;strive:strove,striven;\
swear:swore,sworn;sweep:swept;swell:swollen;swim:swam,swum;swing:swung;take:took,taken;teach:taught;tear:tore,torn;tell:told;\
think:thought;throw:threw,thrown;tread:trod,trodden;understand:understood;wake:woke,woken;wear:wore,worn;weave:wove,woven;weep:wept;\
win:won;wind:wound;withdraw:withdrew,withdrawn;write:wrote,written;\
child:children;man:men;woman:women;person:people;foot:feet;tooth:teeth;goose:geese;mouse:mice;louse:lice;ox:oxen;\
analysis:analyses;crisis:crises;thesis:theses;phenomenon:phenomena;criterion:criteria;datum:data;medium:media;index:indices;\
cactus:cacti;fungus:fungi;nucleus:nuclei;radius:radii;stimulus:stimuli;knife:knives;life:lives;wife:wives;leaf:leaves;half:halves;\
wolf:wolves;shelf:shelves;thief:thieves;calf:calves;loaf:loaves;self:selves;\
good:better,best;well:better,best;bad:worse,worst;badly:worse,worst;far:farther,farthest,further,furthest;little:less,least;\
much:more,most;many:more,most;old:elder,eldest";

fn table(lang: &str) -> Option<&'static HashMap<String, Vec<String>>> {
    static DE_MAP: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    static EN_MAP: OnceLock<HashMap<String, Vec<String>>> = OnceLock::new();
    let (cell, source) = match lang.split(['-', '_']).next().unwrap_or("").to_ascii_lowercase().as_str() {
        "de" => (&DE_MAP, DE),
        "en" => (&EN_MAP, EN),
        _ => return None,
    };
    Some(cell.get_or_init(|| {
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        for entry in source.split(';') {
            let Some((base, forms)) = entry.split_once(':') else { continue };
            for form in forms.split(',') {
                let list = map.entry(form.trim().to_lowercase()).or_default();
                if !list.iter().any(|b| b == base) {
                    list.push(base.to_string());
                }
            }
        }
        map
    }))
}

// The base forms of an irregular form (empty if it is none).
pub fn base_forms(lang: &str, word: &str) -> Vec<String> {
    let Some(map) = table(lang) else { return Vec::new() };
    map.get(&word.to_lowercase()).cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn irregular_forms() {
        assert_eq!(base_forms("de-DE", "ging"), vec!["gehen"]);
        assert_eq!(base_forms("de-AT", "Gegangen"), vec!["gehen"]);
        assert_eq!(base_forms("de", "besser"), vec!["gut"]);
        assert_eq!(base_forms("en-US", "went"), vec!["go"]);
        assert_eq!(base_forms("en-GB", "children"), vec!["child"]);
        assert_eq!(base_forms("en", "better"), vec!["good", "well"]);
        assert!(base_forms("fr", "allé").is_empty());
        assert!(base_forms("de", "Haus").is_empty());
    }
}
