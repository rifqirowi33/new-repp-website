var typingInProgress = false;
var timeoutID;
var currentFullText = "";

function resetDialog() {
    clearTimeout(timeoutID);
    var dialog = document.getElementById("dialog");
    var dialogText = dialog.querySelector('.typing-animation');
    dialogText.innerHTML = '';
    dialog.style.display = 'none';
    typingInProgress = false;
}

function escapeHtmlChar(ch) {
    return ch === '<' ? "&lt;" : ch;
}

function runTypewriter(text, speed) {
    resetDialog();

    var dialog = document.getElementById("dialog");
    var dialogText = dialog.querySelector('.typing-animation');
    currentFullText = text;

    var i = 0;
    dialog.style.display = 'block';
    typingInProgress = true;

    function typeWriter() {
        if (i < text.length) {
            dialogText.innerHTML += escapeHtmlChar(text.charAt(i));
            i++;
            timeoutID = setTimeout(typeWriter, speed);
        } else {
            typingInProgress = false;
        }
    }

    typeWriter();
}

function finishTypingImmediately() {
    if (!typingInProgress) return;
    clearTimeout(timeoutID);
    var dialog = document.getElementById("dialog");
    var dialogText = dialog.querySelector('.typing-animation');
    dialog.style.display = 'block';

    var escaped = "";
    for (var i = 0; i < currentFullText.length; i++) {
        escaped += escapeHtmlChar(currentFullText.charAt(i));
    }
    dialogText.innerHTML = escaped;
    typingInProgress = false;
}

function showTextWithTyping(text) {
    runTypewriter(text, 45);
}

function showDialogWithTyping(text) {
    runTypewriter(text, 25);
}

function breakTextIntoParagraphs(text, maxChars) {
    var paragraphs = [];
    var lines = text.split('\n');

    lines.forEach(function (line) {
        var words = line.split(' ');
        var currentLine = "";
        words.forEach(function (word) {
            if (currentLine.length + word.length + 1 <= maxChars) {
                currentLine += word + " ";
            } else {
                paragraphs.push(currentLine.trim());
                currentLine = word + " ";
            }
        });

        if (currentLine !== "") {
            paragraphs.push(currentLine.trim());
        }
    });

    return paragraphs.join('\n');
}

function setActiveCategory(activeLink) {
    var links = document.querySelectorAll(".container a");
    links.forEach(function (link) {
        link.classList.remove("active");
    });
    if (activeLink) {
        activeLink.classList.add("active");
    }
}

function loadInitialNotepad(file) {
    fetch("/Asset/content/" + file)
        .then(function (response) { return response.text(); })
        .then(function (text) {
            var prefix = "* REPP : ";
            var paragraphs = breakTextIntoParagraphs(text.trim(), 500);
            showTextWithTyping(prefix + "\n" + paragraphs);
        })
        .catch(function (error) {
            console.error("Error loading initial notepad:", error);
        });
}

function readFile(aElement) {
    var dataFile = aElement.getAttribute("data-file");
    setActiveCategory(aElement);

    fetch("/Asset/content/" + dataFile)
        .then(function (response) { return response.text(); })
        .then(function (text) {
            var prefix = "* REPP : ";
            var paragraphs = breakTextIntoParagraphs(text.trim(), 500);
            showDialogWithTyping(prefix + "\n" + paragraphs);
        })
        .catch(function (error) {
            console.error("Error reading file:", error);
            typingInProgress = false;
        });
}

function addClickListenerToA() {
    var aElements = document.querySelectorAll(".container a");
    aElements.forEach(function (a) {
        a.addEventListener("click", function (event) {
            event.preventDefault();
            readFile(a);
        });
    });

    var npcStage = document.querySelector(".npc-stage");
    if (npcStage) {
        npcStage.addEventListener("click", function () {
            finishTypingImmediately();
        });
    }
}

document.addEventListener("DOMContentLoaded", function () {
    var initialNotepadFile = "/show.txt";
    loadInitialNotepad(initialNotepadFile);
    addClickListenerToA();
});
