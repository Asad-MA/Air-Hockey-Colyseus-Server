import axios from "axios";

axios.get('http://localhost:3001/api/users', {
    headers: { 
        Origin: 'http://localhost',
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJuYW1lIjoiQXNhZCBSUyIsImVtYWlsIjoiYXNhZC5uZXh0c3RhaXJAZ21haWwuY29tIiwidHlwZSI6ImFjY2VzcyIsImlhdCI6MTc0MjQ5NDIwNCwiZXhwIjoxNzQyNDk0NTA0fQ.CkFvXnqgwTMZv0XCNIJVQXMeCM2_3KYXVT4juKRn7to' }
  })
  .then(response => {
    console.log(response.data);
  })
  .catch(error => {
    console.error(error.message);
  });
  