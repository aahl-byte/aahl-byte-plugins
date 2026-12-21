import json
import sys
import tokenize


def read_comments(file):
    comments = []
    try:
        with open(file, "rb") as source:
            for token in tokenize.tokenize(source.readline):
                if token.type == tokenize.COMMENT:
                    comments.append({"line": token.start[0], "raw": token.string})
    except (tokenize.TokenError, SyntaxError, UnicodeDecodeError) as error:
        return {"file": file, "comments": comments, "unreadable": f"python3 could not tokenize it: {error}"}
    return {"file": file, "comments": comments}


print(json.dumps([read_comments(file) for file in sys.argv[1:]]))
